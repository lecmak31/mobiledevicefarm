import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import type { FastifyInstance } from 'fastify';

const shell = vi.hoisted(() => ({ commands: [] as string[], output: '' }));
vi.mock('../src/android/shell.js', () => ({
  executeShell: vi.fn(async (_tracker: unknown, _serial: string, command: string) => {
    shell.commands.push(command);
    return shell.output;
  }),
}));

const { startProviderApi } = await import('../src/api.js');

/** The route itself, with the phone's shell replaced: what reaches `am start`, and what comes back. */
describe('POST /devices/:serial/open-url', () => {
  let app: FastifyInstance;
  let base: string;

  beforeAll(async () => {
    app = await startProviderApi({ port: 0, tracker: {} as never, workers: new Map([['S1', {} as never]]) });
    const address = app.server.address();
    base = `http://localhost:${typeof address === 'object' && address ? address.port : 0}`;
  });
  afterAll(async () => {
    await app.close();
  });
  beforeEach(() => {
    shell.commands = [];
    shell.output = 'Starting: Intent { act=android.intent.action.VIEW }\n';
  });

  const post = (body?: unknown) =>
    fetch(`${base}/devices/S1/open-url`, {
      method: 'POST',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  it('adres z apostrofem trafia do am start jako jeden zacytowany argument', async () => {
    const res = await post({ url: "https://x.pl/?q=it's;reboot" });
    expect(res.status).toBe(200);
    expect(shell.commands).toEqual(["am start -a android.intent.action.VIEW -d 'https://x.pl/?q=it'\\''s;reboot'"]);
  });

  it('nic na telefonie nie otworzy adresu — 422 url_not_handled', async () => {
    shell.output = 'Error: Activity not started, unable to resolve Intent { dat=myapp://x }\n';
    const res = await post({ url: 'myapp://x' });
    expect(res.status).toBe(422);
    expect((await res.json()).code).toBe('url_not_handled');
  });

  it('bez adresu albo bez ciała — 400, nie 500, i nic nie idzie na telefon', async () => {
    for (const body of [undefined, {}, { url: 42 }]) {
      const res = await post(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(shell.commands).toEqual([]);
  });
});
