import type { FastifyPluginAsync } from 'fastify';
import { checkDatabase } from '../db/client.js';
import { checkRedis } from '../messaging/redis.js';
import { registry } from '../telemetry/metrics.js';
import { buildInfo } from '../build-info.js';

const startTime = Date.now();

const healthRoutes: FastifyPluginAsync = async (fastify) => {
  // The supervisor polls this every 10 s: at info level that was ~25 log lines
  // per check, millions of lines a month. Only warnings and errors get logged.
  fastify.get('/healthz', { logLevel: 'warn' }, async (_request, reply) => {
    const dbOk = await checkDatabase();
    const redisOk = await checkRedis();
    const allOk = dbOk && redisOk;

    const status = allOk ? 'ok' : 'degraded';
    const httpStatus = allOk ? 200 : 503;

    return reply.status(httpStatus).send({
      status,
      // Version and commit hash, not a constant baked into the code: without it
      // there's no telling what is actually running on a given machine.
      version: buildInfo.version,
      commit: buildInfo.commit,
      builtAt: buildInfo.builtAt,
      uptime: Math.floor((Date.now() - startTime) / 1000),
      checks: {
        database: dbOk ? 'ok' : 'error',
        redis: redisOk ? 'ok' : 'error',
      },
    });
  });

  fastify.get('/readyz', async (_request, reply) => {
    const dbOk = await checkDatabase();
    const redisOk = await checkRedis();

    if (dbOk && redisOk) {
      return reply.status(200).send({ status: 'ready' });
    }
    return reply.status(503).send({ status: 'not ready' });
  });

  fastify.get('/metrics', async (_request, reply) => {
    const metrics = await registry.metrics();
    return reply
      .header('Content-Type', registry.contentType)
      .send(metrics);
  });
};

export default healthRoutes;
