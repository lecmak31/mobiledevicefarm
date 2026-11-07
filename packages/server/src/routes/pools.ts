import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { db } from '../db/client.js';
import { devicePools, devices } from '../db/schema.js';
import { eq } from 'drizzle-orm';

const poolRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // GET /api/v1/pools
  fastify.get(
    '/',
    { preHandler: requirePermission('pool:view') },
    async (_request, reply) => {
      const allPools = await db.select().from(devicePools).orderBy(devicePools.name);

      // Count devices per pool
      const allDevices = await db
        .select({ poolId: devices.poolId })
        .from(devices);

      const deviceCounts = new Map<string, number>();
      for (const d of allDevices) {
        if (d.poolId) {
          deviceCounts.set(d.poolId, (deviceCounts.get(d.poolId) ?? 0) + 1);
        }
      }

      const result = allPools.map((p) => ({
        ...p,
        deviceCount: deviceCounts.get(p.id) ?? 0,
      }));

      return reply.send({ pools: result });
    }
  );

  // POST /api/v1/pools
  fastify.post(
    '/',
    { preHandler: requirePermission('pool:manage') },
    async (request, reply) => {
      const { name, description, teamId } = request.body as {
        name?: string;
        description?: string;
        teamId?: string | null;
      };
      if (!name?.trim()) {
        return reply.status(400).send({ error: 'name is required', code: 'name_required' });
      }

      const [pool] = await db
        .insert(devicePools)
        .values({
          name: name.trim(),
          description: description ?? null,
          teamId: teamId ?? null,
        })
        .returning();

      return reply.status(201).send({ pool });
    }
  );

  // PATCH /api/v1/pools/:id
  fastify.patch<{ Params: { id: string } }>(
    '/:id',
    { preHandler: requirePermission('pool:manage') },
    async (request, reply) => {
      const { name, description, teamId } = request.body as {
        name?: string;
        description?: string;
        teamId?: string | null;
      };

      const updates: Record<string, any> = {};
      if (name !== undefined) updates.name = name.trim();
      if (description !== undefined) updates.description = description;
      if (teamId !== undefined) updates.teamId = teamId;

      const [updated] = await db
        .update(devicePools)
        .set(updates)
        .where(eq(devicePools.id, request.params.id))
        .returning();

      if (!updated) return reply.status(404).send({ error: 'Pool not found', code: 'pool_not_found' });
      return reply.send({ pool: updated });
    }
  );

  // DELETE /api/v1/pools/:id
  fastify.delete<{ Params: { id: string } }>(
    '/:id',
    { preHandler: requirePermission('pool:manage') },
    async (request, reply) => {
      // Unassign devices from this pool
      await db
        .update(devices)
        .set({ poolId: null, updatedAt: new Date() })
        .where(eq(devices.poolId, request.params.id));

      const [deleted] = await db
        .delete(devicePools)
        .where(eq(devicePools.id, request.params.id))
        .returning();

      if (!deleted) return reply.status(404).send({ error: 'Pool not found', code: 'pool_not_found' });
      return reply.send({ message: 'Pool deleted' });
    }
  );

  // POST /api/v1/pools/:id/devices — assign device to pool
  fastify.post<{ Params: { id: string } }>(
    '/:id/devices',
    { preHandler: requirePermission('pool:manage') },
    async (request, reply) => {
      const { serial } = request.body as { serial?: string };
      if (!serial) return reply.status(400).send({ error: 'serial is required', code: 'serial_required' });

      const [device] = await db
        .update(devices)
        .set({ poolId: request.params.id, updatedAt: new Date() })
        .where(eq(devices.serial, serial))
        .returning();

      if (!device) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      return reply.send({ device });
    }
  );

  // DELETE /api/v1/pools/:id/devices/:serial — remove device from pool
  fastify.delete<{ Params: { id: string; serial: string } }>(
    '/:id/devices/:serial',
    { preHandler: requirePermission('pool:manage') },
    async (request, reply) => {
      const [device] = await db
        .update(devices)
        .set({ poolId: null, updatedAt: new Date() })
        .where(eq(devices.serial, request.params.serial))
        .returning();

      if (!device) return reply.status(404).send({ error: 'Device not found', code: 'device_not_found' });
      return reply.send({ message: 'Device removed from pool' });
    }
  );
};

export default poolRoutes;
