import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import {
  addSSEClient,
  removeSSEClient,
} from '../messaging/device-subscriber.js';

const eventRoutes: FastifyPluginAsync = async (fastify) => {
  // GET /api/v1/events/devices - SSE stream of status changes of the devices
  // this person can see (same rule as the device list)
  fastify.get(
    '/devices',
    { preHandler: authenticate },
    async (request, reply) => {
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no', // Disable nginx buffering for SSE
      });

      // Send initial ping
      reply.raw.write('event: ping\ndata: connected\n\n');

      const client = {
        // authenticate ran first, so there is a user; who it is decides which
        // device events this stream receives.
        userId: request.user!.sub,
        send: (data: string) => {
          reply.raw.write(data);
        },
        close: () => {
          reply.raw.end();
        },
      };

      addSSEClient(client);

      // Keep connection alive with periodic pings
      const pingInterval = setInterval(() => {
        try {
          reply.raw.write('event: ping\ndata: keepalive\n\n');
        } catch {
          clearInterval(pingInterval);
          removeSSEClient(client);
        }
      }, 30_000);

      request.raw.on('close', () => {
        clearInterval(pingInterval);
        removeSSEClient(client);
      });

      // Don't end the response — keep it open for SSE
      await reply;
    }
  );
};

export default eventRoutes;
