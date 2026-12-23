import { describe, it, expect } from 'vitest';
import Fastify from 'fastify';
import { loopbackOnly } from '../src/loopback-only.js';

/** The provider API has no login - only this machine (the server) may call it. */
describe('Provider API only for this machine', () => {
  const app = Fastify();
  loopbackOnly(app);
  let shellRan = false;
  app.post('/devices/:serial/shell', async () => {
    shellRan = true;
    return { output: '' };
  });

  it('the server from localhost gets through', async () => {
    for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
      const res = await app.inject({ method: 'POST', url: '/devices/X/shell', payload: { command: 'id' }, remoteAddress });
      expect(res.statusCode, remoteAddress).toBe(200);
    }
  });

  it('a caller from the network gets 403 and the command does not run', async () => {
    shellRan = false;
    const res = await app.inject({ method: 'POST', url: '/devices/X/shell', payload: { command: 'reboot' }, remoteAddress: '192.168.33.10' });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('provider_local_only');
    expect(shellRan).toBe(false);
  });
});
