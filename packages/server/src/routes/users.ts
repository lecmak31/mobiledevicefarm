import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { db } from '../db/client.js';
import {
  users,
  accessTokens,
  adbKeys,
  deviceQueue,
  deviceSessions,
  deviceBookings,
  bookingSeries,
} from '../db/schema.js';
import { and, count, eq, gt, ilike, isNull, or } from 'drizzle-orm';
import { writeAuditLog } from '../services/audit.service.js';
import { updateUserSchema, setPasswordSchema } from '@mdf/shared';
import { hashPassword, bumpPasswordEpoch, issueResetCode } from '../services/auth.service.js';

/*
  `user:manage` belongs to the admin role. Without these two checks an admin could
  take over a super-admin (password, reset code), remove one, or promote itself.
*/
const SUPER_ADMIN = 'super-admin';

function forbidSuperAdminTarget(actorRole: string, targetRole: string | undefined) {
  return actorRole !== SUPER_ADMIN && targetRole === SUPER_ADMIN
    ? { error: 'Only a super-admin can manage a super-admin account', code: 'super_admin_protected' }
    : null;
}

export function forbidRoleGrant(actorRole: string, requestedRole: string | undefined) {
  return actorRole !== SUPER_ADMIN && requestedRole === SUPER_ADMIN
    ? { error: 'Only a super-admin can grant the super-admin role', code: 'role_not_allowed' }
    : null;
}

const userRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  const targetRole = async (id: string) =>
    (await db.select({ role: users.role }).from(users).where(eq(users.id, id)).limit(1))[0]?.role;

  // GET /api/v1/users - list users (requires user:view)
  //
  // Without parameters: every account (there used to be a hard cap of 100, so
  // anyone past the first hundred could neither be seen nor found). Optional:
  // `q` searches name and email on the server, `page` + `limit` paginate;
  // `total` is the count matching `q`, so a client can draw the pages, and
  // `totalAll` the count of every account.
  fastify.get<{ Querystring: { q?: string; page?: string; limit?: string } }>(
    '/',
    { preHandler: requirePermission('user:view') },
    async (request, reply) => {
      const q = (request.query.q ?? '').trim();
      const limitRaw = request.query.limit;
      const limit = limitRaw === undefined ? undefined : Number(limitRaw);
      const page = Math.max(1, Number(request.query.page ?? 1) || 1);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 500)) {
        return reply.status(400).send({ error: 'limit must be an integer from 1 to 500', code: 'invalid_limit' });
      }

      // Deleted accounts stay in the DB for history, but have no business on
      // the list - for the admin they're gone.
      const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const where = q
        ? and(isNull(users.deletedAt), or(ilike(users.name, pattern), ilike(users.email, pattern)))
        : isNull(users.deletedAt);

      const [{ total }] = await db.select({ total: count() }).from(users).where(where);
      // Every account, for "found 7 of 1284" while searching.
      const totalAll = q
        ? (await db.select({ n: count() }).from(users).where(isNull(users.deletedAt)))[0].n
        : total;
      const base = db
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
          teamId: users.teamId,
          isActive: users.isActive,
          lastLoginAt: users.lastLoginAt,
          createdAt: users.createdAt,
        })
        .from(users)
        .where(where)
        .orderBy(users.name, users.email);
      const rows = limit === undefined ? await base : await base.limit(limit).offset((page - 1) * limit);

      return reply.send({ users: rows, total, totalAll, page: limit === undefined ? 1 : page, limit: limit ?? null });
    }
  );

  // PATCH /api/v1/users/:id — update user role/team (requires user:manage)
  fastify.patch<{ Params: { id: string } }>(
    '/:id',
    { preHandler: requirePermission('user:manage') },
    async (request, reply) => {
      const parsed = updateUserSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation failed',
          code: 'validation_failed',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const actorRole = request.user!.role;
      const denied =
        forbidRoleGrant(actorRole, parsed.data.role) ??
        forbidSuperAdminTarget(actorRole, await targetRole(request.params.id));
      if (denied) return reply.status(403).send(denied);

      const updateData: Record<string, unknown> = {
        updatedAt: new Date(),
      };
      if (parsed.data.name !== undefined) updateData.name = parsed.data.name;
      if (parsed.data.role !== undefined) updateData.role = parsed.data.role;
      if (parsed.data.teamId !== undefined) updateData.teamId = parsed.data.teamId;
      if (parsed.data.isActive !== undefined) updateData.isActive = parsed.data.isActive;

      const [updated] = await db
        .update(users)
        .set(updateData)
        .where(eq(users.id, request.params.id))
        .returning({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
          teamId: users.teamId,
          isActive: users.isActive,
        });

      if (!updated) {
        return reply.status(404).send({ error: 'User not found', code: 'user_not_found' });
      }

      return reply.send({ user: updated });
    }
  );
  /**
   * POST /api/v1/users/:id/password — admin sets a new password.
   *
   * The farm can't send mail, so there's no "forgot password" recovery. Without
   * this route the only way out of a forgotten password was to delete the
   * account and re-register — which works but gets tedious with a larger team
   * and loses the team assignment and role.
   *
   * The account is forced to change its password at next login, since a password
   * set by someone else is known to at least that person — the same principle
   * as admin-created accounts.
   *
   * You can't change your own password here — that's what the change-password
   * screen (which asks for the old one) is for. Otherwise a hijacked admin
   * session could change the admin's password without knowing the previous one.
   */
  fastify.post<{ Params: { id: string } }>(
    '/:id/password',
    { preHandler: requirePermission('user:manage') },
    async (request, reply) => {
      const id = request.params.id;

      if (id === request.user!.sub) {
        return reply.status(400).send({
          error: 'Własne hasło zmienia się na ekranie zmiany hasła',
          code: 'own_password_via_change_screen',
        });
      }

      const parsed = setPasswordSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({
          error: 'Validation failed',
          code: 'validation_failed',
          details: parsed.error.flatten().fieldErrors,
        });
      }

      const [account] = await db
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(and(eq(users.id, id), isNull(users.deletedAt)))
        .limit(1);

      if (!account) {
        return reply.status(404).send({ error: 'User not found', code: 'user_not_found' });
      }
      const deniedTarget = forbidSuperAdminTarget(request.user!.role, await targetRole(id));
      if (deniedTarget) return reply.status(403).send(deniedTarget);

      const now = new Date();
      await db
        .update(users)
        .set({
          passwordHash: await hashPassword(parsed.data.password),
          mustChangePassword: true,
          passwordChangedAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, id));
      // New password epoch = instant invalidation of the reset account's sessions.
      bumpPasswordEpoch(id, now);

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'user.password.reset',
        resourceType: 'user',
        resourceId: id,
        // The password itself goes nowhere — the log keeps the fact and whose.
        details: { accountEmail: account.email },
      });

      return reply.send({ message: 'Password set' });
    }
  );

  // POST /api/v1/users/:id/reset-code — one-time reset code to hand to the user
  // (no mail). The user enters it at login and sets a new password. Code
  // returned ONCE; only its hash is stored.
  fastify.post<{ Params: { id: string } }>(
    '/:id/reset-code',
    { preHandler: requirePermission('user:manage') },
    async (request, reply) => {
      const id = request.params.id;
      const [account] = await db
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(and(eq(users.id, id), isNull(users.deletedAt)))
        .limit(1);
      if (!account) {
        return reply.status(404).send({ error: 'User not found', code: 'user_not_found' });
      }
      const deniedTarget = forbidSuperAdminTarget(request.user!.role, await targetRole(id));
      if (deniedTarget) return reply.status(403).send(deniedTarget);
      const code = await issueResetCode(id);
      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'user.password.reset-code',
        resourceType: 'user',
        resourceId: id,
        details: { accountEmail: account.email },
      });
      return reply.send({ code });
    }
  );

  /**
   * DELETE /api/v1/users/:id — delete an account.
   *
   * Deletion differs from deactivation in that it FREES the email and name: the
   * same person can register anew. Deactivation leaves them taken, because the
   * account is meant to return.
   *
   * We don't delete the row. Device sessions, bookings and the event log point
   * to it — dropping it along with them would erase the answer to "who held this
   * phone last week", one of the things the farm exists for. Instead the account
   * is wiped: email and name freed, password cleared, ADB keys and API tokens
   * removed, future bookings cancelled. It disappears from lists.
   */
  fastify.delete<{ Params: { id: string } }>(
    '/:id',
    { preHandler: requirePermission('user:manage') },
    async (request, reply) => {
      const id = request.params.id;

      if (id === request.user!.sub) {
        return reply.status(400).send({ error: 'Nie można usunąć własnego konta', code: 'cannot_delete_self' });
      }

      const [account] = await db
        .select()
        .from(users)
        .where(and(eq(users.id, id), isNull(users.deletedAt)))
        .limit(1);

      if (!account) {
        return reply.status(404).send({ error: 'User not found', code: 'user_not_found' });
      }
      const deniedTarget = forbidSuperAdminTarget(request.user!.role, await targetRole(id));
      if (deniedTarget) return reply.status(403).send(deniedTarget);

      /*
        An account holding a phone would leave it occupied and uncleaned —
        session cleanup happens on release, and nothing would trigger it here.
        The admin can release someone else's session from the device screen, so
        we say what to do instead of leaving the phone in limbo.
      */
      const [heldDevice] = await db
        .select({ id: deviceSessions.id })
        .from(deviceSessions)
        .where(and(eq(deviceSessions.userId, id), eq(deviceSessions.status, 'active')))
        .limit(1);

      if (heldDevice) {
        return reply.status(409).send({
          error: 'To konto trzyma urządzenie — najpierw je zwolnij',
          code: 'user_holds_device',
        });
      }

      const now = new Date();

      // Things that belong solely to the account and are nobody's history.
      await db.delete(accessTokens).where(eq(accessTokens.userId, id));
      await db.delete(adbKeys).where(eq(adbKeys.userId, id));
      await db.delete(deviceQueue).where(eq(deviceQueue.userId, id));
      await db
        .delete(deviceBookings)
        .where(and(eq(deviceBookings.userId, id), gt(deviceBookings.startsAt, now)));
      await db.delete(bookingSeries).where(eq(bookingSeries.userId, id));

      /*
        The email and name must stop being taken while staying recognizable in
        the DB. A short fragment of the id is enough for uniqueness and doesn't
        reveal who it was.
      */
      const slad = id.slice(0, 8);
      await db
        .update(users)
        .set({
          email: `usuniety-${slad}@usuniete.local`,
          name: `usuniety-${slad}`,
          passwordHash: null,
          isActive: false,
          role: 'viewer',
          deletedAt: now,
          updatedAt: now,
        })
        .where(eq(users.id, id));

      await writeAuditLog({
        userId: request.user!.sub,
        userEmail: request.user!.email,
        action: 'user.delete',
        resourceType: 'user',
        resourceId: id,
        // Who it concerned — in the log, since the account itself no longer shows it.
        details: { removedEmail: account.email, removedName: account.name },
      });

      return reply.send({ message: 'User deleted' });
    }
  );
};

export default userRoutes;
