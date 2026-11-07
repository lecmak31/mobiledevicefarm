import { afterEach, describe, expect, it, vi } from 'vitest';
import { isRotationRefused, isUrlNotHandled, postWdaCommand, WdaCommandError } from '../src/wda-command.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
function options() {
  return { baseUrl: 'http://wda', path: '/orientation', body: { orientation: 'LANDSCAPE' },
    session: vi.fn().mockResolvedValueOnce('old').mockResolvedValue('new'), resetSession: vi.fn() };
}
describe('Komendy sesyjne WDA', () => {
  it('zachowuje odmowę obrotu i nie odtwarza poprawnej sesji', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ value: { error: 'unknown error', message: 'Unable To Rotate Device' } }, { status: 500 }));
    globalThis.fetch = fetch;
    const opts = options();
    await expect(postWdaCommand(opts)).rejects.toThrow('Unable To Rotate Device');
    expect(fetch).toHaveBeenCalledOnce();
    expect(opts.resetSession).not.toHaveBeenCalled();
  });
  it('ponawia dokładnie raz wyłącznie wygasłą sesję', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ value: { error: 'invalid session id', message: 'expired' } }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ value: null }));
    globalThis.fetch = fetch;
    const opts = options();
    expect(await postWdaCommand(opts)).toEqual({ value: null });
    expect(opts.resetSession).toHaveBeenCalledOnce();
    expect(fetch.mock.calls.map(c => c[0])).toEqual(['http://wda/session/old/orientation', 'http://wda/session/new/orientation']);
  });
  it('nie ponawia awarii transportu ani nie gubi jej przyczyny', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('connection reset'));
    const opts = options();
    await expect(postWdaCommand(opts)).rejects.toThrow('connection reset');
    expect(opts.resetSession).not.toHaveBeenCalled();
  });
  it('odróżnia odmowę obrotu od awarii połączenia', () => {
    expect(isRotationRefused(new WdaCommandError(500, 'unknown error', 'Unable To Rotate Device'))).toBe(true);
    expect(isRotationRefused(new Error('connection reset'))).toBe(false);
  });
  it('nie ponawia ponownie odrzuconej sesji w nieskończoność', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => Response.json({ value: { error: 'invalid session id', message: 'expired' } }, { status: 404 }));
    await expect(postWdaCommand(options())).rejects.toThrow('expired');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

});

describe('Otwieranie adresu na iPhonie', () => {
  it('rozpoznaje, że żadna aplikacja nie otworzy adresu (błąd zwrócony przez iPhone 17)', () => {
    const real = 'Error Domain=LSApplicationWorkspaceErrorDomain Code=115 "(null)" UserInfo={_LSFile=LSDOpenService.mm, _LSLine=282}';
    expect(isUrlNotHandled(new WdaCommandError(500, 'unknown error', real))).toBe(true);
    expect(isUrlNotHandled(new Error(real))).toBe(true);
    expect(isUrlNotHandled(new Error('WDA not ready'))).toBe(false);
    expect(isUrlNotHandled('LSApplicationWorkspaceErrorDomain')).toBe(false);
  });
});
