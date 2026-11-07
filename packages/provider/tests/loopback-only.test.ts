import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { loopbackOnly } from '../src/loopback-only.js';

/** The provider API has no login — only this machine (the server) may call it. */
describe('API providera tylko dla tej maszyny', () => {
  const app = Fastify();
  loopbackOnly(app);
  let shellRan = false;
  app.post('/devices/:serial/shell', async () => {
    shellRan = true;
    return { output: '' };
  });

  it('serwer z localhosta przechodzi', async () => {
    for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      const res = await app.inject({ method: 'POST', url: '/devices/X/shell', payload: { command: 'id' }, remoteAddress });
      expect(res.statusCode, remoteAddress).toBe(200);
    }
  });

  it('ktoś z sieci dostaje 403, a polecenie się nie wykonuje', async () => {
    shellRan = false;
    const res = await app.inject({ method: 'POST', url: '/devices/X/shell', payload: { command: 'reboot' }, remoteAddress: '192.168.33.10' });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('provider_local_only');
    expect(shellRan).toBe(false);
  });
});
