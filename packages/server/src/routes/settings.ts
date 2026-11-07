import type { FastifyPluginAsync } from 'fastify';
import { authenticate, getClientIp } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { writeAuditLog } from '../services/audit.service.js';
import {
  SETTINGS,
  getAllSettings,
  setSetting,
  isSettingKey,
  validateSetting,
  InvalidSettingError,
  type SettingKey,
  type SettingValue,
} from '../services/settings.service.js';

/**
 * Global farm settings.
 *
 * Reads are available to any logged-in user: the UI needs to know whether
 * artifact collection is enabled, so it doesn't promise logs that won't come.
 * Writes are admin-only — these toggles affect the whole farm.
 */
const settingsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // GET /api/v1/settings
  fastify.get(
    '/',
    {
      schema: {
        summary: 'Global settings',
        description:
          'Returns the effective values with defaults applied. The definitions ' +
          'carry type and bounds, so the UI checks the same thing the API does.',
      },
    },
    async (_request, reply) => {
      return reply.send({
        settings: await getAllSettings(),
        definitions: SETTINGS,
      });
    }
  );

  // PATCH /api/v1/settings
  fastify.patch(
    '/',
    {
      preHandler: requirePermission('settings:manage'),
      schema: {
        summary: 'Change global settings',
        description:
          'Takes a key→value map. An unknown key is rejected — ' +
          'the settings registry is closed.',
      },
    },
    async (request, reply) => {
      const body = (request.body ?? {}) as Record<string, unknown>;
      const entries = Object.entries(body);

      if (entries.length === 0) {
        return reply.status(400).send({ error: 'Brak ustawień do zmiany', code: 'no_settings' });
      }

      // We validate EVERYTHING before writing anything: a partially applied
      // change would leave the farm in a state nobody asked for.
      const problems: string[] = [];
      for (const [key, value] of entries) {
        if (!isSettingKey(key)) {
          problems.push(`${key}: nieznane ustawienie`);
          continue;
        }
        const reason = validateSetting(key, value);
        if (reason) problems.push(reason);
      }

      if (problems.length > 0) {
        return reply.status(400).send({ error: 'Nieprawidłowe ustawienia', code: 'invalid_settings', problems });
      }

      for (const [key, value] of entries) {
        await setSetting(key as SettingKey, value as SettingValue, request.user!.sub);
      }

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'settings.update',
        resourceType: 'app_settings',
        details: body,
        ipAddress: getClientIp(request),
        userAgent: request.headers['user-agent'],
      });

      return reply.send({ settings: await getAllSettings() });
    }
  );
};

export default settingsRoutes;
export { InvalidSettingError };
