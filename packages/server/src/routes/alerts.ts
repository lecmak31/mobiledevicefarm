import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { listOpenAlerts, evaluateDeviceAlerts } from '../services/device-alerts.service.js';
import { listVisibilityCondition, resolveViewer } from '../services/device-access.js';

/**
 * Farm health alerts.
 *
 * Visible to anyone who sees devices: a drained or overheated phone breaks
 * everyone's tests, not just the admin's. They close themselves, so there's
 * nothing to dismiss here.
 */
const alertRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  fastify.get(
    '/',
    {
      preHandler: requirePermission('device:view'),
      schema: {
        summary: 'Open alerts',
        description:
          'Phones with no signal, drained, overheated, plus sessions held ' +
          'longer than the threshold. An alert disappears on its own when the cause ends.',
      },
    },
    async (request, reply) => {
      const alerts = await listOpenAlerts(listVisibilityCondition(await resolveViewer(request.user!)));
      return reply.send({ alerts });
    }
  );

  // Manual re-evaluation — for the UI after changing thresholds, to avoid
  // waiting a minute for the next run.
  fastify.post(
    '/refresh',
    {
      preHandler: requirePermission('settings:manage'),
      schema: { summary: 'Re-evaluate alerts now' },
    },
    async (request, reply) => {
      const report = await evaluateDeviceAlerts();
      const alerts = await listOpenAlerts(listVisibilityCondition(await resolveViewer(request.user!)));
      return reply.send({ ...report, alerts });
    }
  );
};

export default alertRoutes;
