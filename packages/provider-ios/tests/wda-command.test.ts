import { afterEach, describe, expect, it, vi } from 'vitest';
import { isRotationRefused, isUrlNotHandled, postWdaCommand, WdaCommandError } from '../src/wda-command.js';

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
function options() {
  return { baseUrl: 'http://wda', path: '/orientation', body: { orientation: 'LANDSCAPE' },
    session: vi.fn().mockResolvedValueOnce('old').mockResolvedValue('new'), resetSession: vi.fn() };
}
describe('WDA session commands', () => {
  it('keeps a rotation refusal and does not recreate a valid session', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({ value: { error: 'unknown error', message: 'Unable To Rotate Device' } }, { status: 500 }));
    globalThis.fetch = fetch;
    const opts = options();
    await expect(postWdaCommand(opts)).rejects.toThrow('Unable To Rotate Device');
    expect(fetch).toHaveBeenCalledOnce();
    expect(opts.resetSession).not.toHaveBeenCalled();
  });
  it('retries exactly once, only for an expired session', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ value: { error: 'invalid session id', message: 'expired' } }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ value: null }));
    globalThis.fetch = fetch;
    const opts = options();
    expect(await postWdaCommand(opts)).toEqual({ value: null });
    expect(opts.resetSession).toHaveBeenCalledOnce();
    expect(fetch.mock.calls.map(c => c[0])).toEqual(['http://wda/session/old/orientation', 'http://wda/session/new/orientation']);
  });
  it('does not retry a transport failure nor lose its cause', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('connection reset'));
    const opts = options();
    await expect(postWdaCommand(opts)).rejects.toThrow('connection reset');
    expect(opts.resetSession).not.toHaveBeenCalled();
  });
  it('distinguishes a rotation refusal from a connection failure', () => {
    expect(isRotationRefused(new WdaCommandError(500, 'unknown error', 'Unable To Rotate Device'))).toBe(true);
    expect(isRotationRefused(new Error('connection reset'))).toBe(false);
  });
  it('does not retry a repeatedly rejected session forever', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async () => Response.json({ value: { error: 'invalid session id', message: 'expired' } }, { status: 404 }));
    await expect(postWdaCommand(options())).rejects.toThrow('expired');
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });

});

describe('Opening a URL on iPhone', () => {
  it('recognizes that no app will open the URL (error returned by iPhone 17)', () => {
    const real = 'Error Domain=LSApplicationWorkspaceErrorDomain Code=115 "(null)" UserInfo={_LSFile=LSDOpenService.mm, _LSLine=282}';
    expect(isUrlNotHandled(new WdaCommandError(500, 'unknown error', real))).toBe(true);
    expect(isUrlNotHandled(new Error(real))).toBe(true);
    expect(isUrlNotHandled(new Error('WDA not ready'))).toBe(false);
    expect(isUrlNotHandled('LSApplicationWorkspaceErrorDomain')).toBe(false);
  });
});
