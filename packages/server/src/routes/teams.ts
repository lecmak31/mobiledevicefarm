import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { db } from '../db/client.js';
import { teams, users, devicePools } from '../db/schema.js';
import { eq } from 'drizzle-orm';

const teamRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // GET /api/v1/teams
  fastify.get(
    '/',
    { preHandler: requirePermission('team:view') },
    async (_request, reply) => {
      const allTeams = await db.select().from(teams).orderBy(teams.name);

      // Count members per team
      const allUsers = await db
        .select({ teamId: users.teamId })
        .from(users)
        .where(eq(users.isActive, true));

      const memberCounts = new Map<string, number>();
      for (const u of allUsers) {
        if (u.teamId) {
          memberCounts.set(u.teamId, (memberCounts.get(u.teamId) ?? 0) + 1);
        }
      }

      const result = allTeams.map((t) => ({
        ...t,
        memberCount: memberCounts.get(t.id) ?? 0,
      }));

      return reply.send({ teams: result });
    }
  );

  // POST /api/v1/teams
  fastify.post(
    '/',
    { preHandler: requirePermission('team:manage') },
    async (request, reply) => {
      const { name, description } = request.body as {
        name?: string;
        description?: string;
      };
      if (!name?.trim()) {
        return reply.status(400).send({ error: 'name is required', code: 'name_required' });
      }

      const [team] = await db
        .insert(teams)
        .values({ name: name.trim(), description: description ?? null })
        .returning();

      return reply.status(201).send({ team });
    }
  );

  // PATCH /api/v1/teams/:id
  fastify.patch<{ Params: { id: string } }>(
    '/:id',
    { preHandler: requirePermission('team:manage') },
    async (request, reply) => {
      const { name, description } = request.body as {
        name?: string;
        description?: string;
      };

      const updates: Record<string, any> = {};
      if (name !== undefined) updates.name = name.trim();
      if (description !== undefined) updates.description = description;

      const [updated] = await db
        .update(teams)
        .set(updates)
        .where(eq(teams.id, request.params.id))
        .returning();

      if (!updated) return reply.status(404).send({ error: 'Team not found', code: 'team_not_found' });
      return reply.send({ team: updated });
    }
  );

  // DELETE /api/v1/teams/:id
  fastify.delete<{ Params: { id: string } }>(
    '/:id',
    { preHandler: requirePermission('team:manage') },
    async (request, reply) => {
      // Unassign users and pools from this team first
      await db
        .update(users)
        .set({ teamId: null, updatedAt: new Date() })
        .where(eq(users.teamId, request.params.id));
      await db
        .update(devicePools)
        .set({ teamId: null })
        .where(eq(devicePools.teamId, request.params.id));

      const [deleted] = await db
        .delete(teams)
        .where(eq(teams.id, request.params.id))
        .returning();

      if (!deleted) return reply.status(404).send({ error: 'Team not found', code: 'team_not_found' });
      return reply.send({ message: 'Team deleted' });
    }
  );
};

export default teamRoutes;
