import type { FastifyInstance } from 'fastify';
import { isLoopbackAddress } from '@mdf/shared/loopback';

/**
 * The provider API answers only this machine.
 *
 * It has no login: `/devices/:serial/shell`, APK install, SMS and clipboard were
 * reachable from the whole LAN, bypassing the server's accounts and permissions.
 * The server calls it over localhost; the phone image goes through the separate
 * stream ports, which this does not touch.
 */
export function loopbackOnly(app: FastifyInstance): void {
  app.addHook('onRequest', async (request, reply) => {
    if (!isLoopbackAddress(request.socket.remoteAddress)) {
      return reply.status(403).send({ error: 'The provider API only answers this machine', code: 'provider_local_only' });
    }
  });
}
