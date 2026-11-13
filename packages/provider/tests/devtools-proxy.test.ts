import { describe, it, expect, afterEach, vi } from 'vitest';
import { WebSocketServer, WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';

// The forward removal shells out to adb — not in tests.
vi.mock('node:child_process', async (orig) => ({
  ...(await orig<typeof import('node:child_process')>()),
  execSync: vi.fn(() => Buffer.from('')),
}));

const { attachDevtools, devtoolsStatus, devtoolsAcceptsTicket, closeDevtools, enableInspect, DevtoolsOpenError, parseDevtoolsForwards, __testing } = await import(
  '../src/android/webview-inspect.js'
);

const servers: WebSocketServer[] = [];
afterEach(() => {
  closeDevtools('S1');
  for (const s of servers.splice(0)) s.close();
});

function listen(onConnection: (ws: WebSocket, path: string) => void): Promise<number> {
  return new Promise((resolve) => {
    const wss = new WebSocketServer({ port: 0 }, () => resolve((wss.address() as AddressInfo).port));
    wss.on('connection', (ws, req) => onConnection(ws, req.url ?? ''));
    servers.push(wss);
  });
}

const nextMessage = (ws: WebSocket) =>
  new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));

/** A fake page target answering CDP calls, and a "stream port" that attaches the frontend. */
async function setup() {
  let pagePath = '';
  const pagePort = await listen((ws, path) => {
    pagePath = path;
    ws.on('message', (d) => {
      const msg = JSON.parse(d.toString());
      ws.send(JSON.stringify({ id: msg.id, result: { echoed: msg.method } }));
    });
  });
  __testing.prepareLink('S1', pagePort, '/devtools/page/ABC');
  const streamPort = await listen((ws) => attachDevtools('S1', ws, 'T1'));
  const frontend = new WebSocket(`ws://127.0.0.1:${streamPort}/devtools/ticket`);
  await new Promise((r) => frontend.once('open', r));
  return { frontend, pagePath: () => pagePath, streamPort };
}

describe('DevTools proxy', () => {
  it('pipes CDP both ways to the prepared page path, text frames intact', async () => {
    const { frontend, pagePath } = await setup();
    frontend.send(JSON.stringify({ id: 1, method: 'DOM.getDocument' }));
    expect(JSON.parse(await nextMessage(frontend))).toEqual({ id: 1, result: { echoed: 'DOM.getDocument' } });
    expect(pagePath()).toBe('/devtools/page/ABC');
    expect(devtoolsStatus('S1')).toMatchObject({ open: true, attached: true });
    frontend.close();
  });

  it('frontend reconnecting with its own ticket gets back in; a different ticket does not', async () => {
    const { frontend, streamPort } = await setup();
    frontend.close();
    await vi.waitFor(() => expect(devtoolsStatus('S1')).toMatchObject({ open: true, attached: false }));
    expect(devtoolsAcceptsTicket('S1', 'T1')).toBe(true);
    expect(devtoolsAcceptsTicket('S1', 'other')).toBe(false);
    const again = new WebSocket(`ws://127.0.0.1:${streamPort}/devtools/again`);
    await new Promise((r) => again.once('open', r));
    again.send(JSON.stringify({ id: 7, method: 'Page.enable' }));
    expect(JSON.parse(await nextMessage(again))).toEqual({ id: 7, result: { echoed: 'Page.enable' } });
    again.close();
  });

  it('closing the link frees the slot', async () => {
    const { frontend } = await setup();
    closeDevtools('S1');
    expect(devtoolsStatus('S1').open).toBe(false);
    frontend.close();
  });

  it('a second frontend on the same link is turned away', async () => {
    const { frontend, streamPort } = await setup();
    const second = new WebSocket(`ws://127.0.0.1:${streamPort}/devtools/ticket2`);
    const code = await new Promise<number>((r) => second.once('close', (c) => r(c)));
    expect(code).toBe(1013);
    expect(devtoolsStatus('S1').attached).toBe(true);
    frontend.close();
  });

  it('the inspector refuses to enable while DevTools holds the WebView', async () => {
    __testing.prepareLink('S1', 1, '/x');
    await expect(enableInspect({} as never, 'S1')).rejects.toBeInstanceOf(DevtoolsOpenError);
  });
});

describe('orphaned DevTools forwards', () => {
  it('picks only this device\'s forwards to DevTools sockets (not scrcpy, not other phones)', () => {
    const list = [
      'S1 tcp:61428 localabstract:scrcpy_167098d4',
      'S1 tcp:63047 localabstract:webview_devtools_remote_30853',
      'S1 tcp:64214 localabstract:chrome_devtools_remote',
      'S2 tcp:65000 localabstract:webview_devtools_remote_1',
      'S1 tcp:65001 tcp:5555',
    ].join('\n');
    expect(parseDevtoolsForwards(list, 'S1')).toEqual([63047, 64214]);
  });
});
