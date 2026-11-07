import type { FastifyPluginAsync } from 'fastify';
import { and, desc, eq, gte, lte, lt, like, sql, count, avg, type SQL } from 'drizzle-orm';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { db } from '../db/client.js';
import { sessionFeedback, deviceSessions, devices, users } from '../db/schema.js';

/**
 * Session feedback.
 *
 * The user leaves a rating and comment when releasing a device (optional —
 * nothing blocks handing the phone back). An admin reviews them to know what to
 * improve in later versions. The context (session, device, person) is picked up
 * automatically at save time.
 */

const MAX_LIMIT = 200;
const MAX_COMMENT = 2000;

const feedbackRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // POST /api/v1/feedback — leave a rating/comment (any logged-in user).
  fastify.post(
    '/',
    {
      schema: {
        summary: 'Leave session feedback',
        description:
          'Optional rating (1–5) and comment. The context (session, device) ' +
          'is picked up automatically from the active session of the reporter.',
      },
    },
    async (request, reply) => {
      const body = (request.body ?? {}) as { serial?: string; rating?: number; comment?: string };

      const rating =
        typeof body.rating === 'number' && Number.isInteger(body.rating) && body.rating >= 1 && body.rating <= 5
          ? body.rating
          : null;
      const comment =
        typeof body.comment === 'string' && body.comment.trim()
          ? body.comment.trim().slice(0, MAX_COMMENT)
          : null;

      // Empty feedback has no reason to land in the DB.
      if (rating === null && comment === null) {
        return reply.status(400).send({ error: 'Podaj ocenę albo komentarz', code: 'feedback_empty' });
      }

      // Context: this user's latest session on this device (active or just
      // closed by release) — best-effort; we save the feedback even without it.
      let sessionId: string | null = null;
      if (body.serial) {
        const [session] = await db
          .select({ id: deviceSessions.id })
          .from(deviceSessions)
          .innerJoin(devices, eq(devices.id, deviceSessions.deviceId))
          .where(and(eq(devices.serial, body.serial), eq(deviceSessions.userId, request.user!.sub)))
          .orderBy(desc(deviceSessions.startedAt))
          .limit(1);
        sessionId = session?.id ?? null;
      }

      await db.insert(sessionFeedback).values({
        sessionId,
        deviceSerial: body.serial ?? null,
        userId: request.user!.sub,
        userEmail: request.user!.email,
        rating,
        comment,
      });

      return reply.send({ ok: true });
    }
  );

  // GET /api/v1/feedback — list for the admin.
  fastify.get(
    '/',
    {
      preHandler: requirePermission('audit:view'),
      schema: { summary: 'Session feedback', description: 'Ratings and comments; filters and pagination.' },
    },
    async (request, reply) => {
      const q = request.query as Record<string, string | undefined>;
      const conditions: SQL[] = [];
      if (q.email) conditions.push(like(sessionFeedback.userEmail, `%${q.email}%`));
      if (q.serial) conditions.push(eq(sessionFeedback.deviceSerial, q.serial));
      if (q.rating) conditions.push(eq(sessionFeedback.rating, Number(q.rating)));
      if (q.status === 'new' || q.status === 'reviewed') conditions.push(eq(sessionFeedback.status, q.status));
      if (q.from) conditions.push(gte(sessionFeedback.createdAt, new Date(q.from)));
      if (q.to) conditions.push(lte(sessionFeedback.createdAt, new Date(q.to)));
      if (q.before) conditions.push(lt(sessionFeedback.id, Number(q.before)));

      const limit = Math.min(Number(q.limit) || 50, MAX_LIMIT);

      const deviceName = sql<string | null>`coalesce(nullif(${devices.metadata} ->> 'customName', ''), ${devices.marketName}, ${devices.model})`;

      const entriesList = await db
        .select({
          id: sessionFeedback.id,
          createdAt: sessionFeedback.createdAt,
          userEmail: sessionFeedback.userEmail,
          userName: users.name,
          deviceSerial: sessionFeedback.deviceSerial,
          deviceName: deviceName,
          rating: sessionFeedback.rating,
          comment: sessionFeedback.comment,
          status: sessionFeedback.status,
          reviewedAt: sessionFeedback.reviewedAt,
        })
        .from(sessionFeedback)
        .leftJoin(users, eq(users.id, sessionFeedback.userId))
        .leftJoin(devices, eq(devices.serial, sessionFeedback.deviceSerial))
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(sessionFeedback.id))
        .limit(limit + 1);

      const hasMore = entriesList.length > limit;
      const page = hasMore ? entriesList.slice(0, limit) : entriesList;
      return reply.send({
        entries: page,
        nextBefore: hasMore ? page[page.length - 1].id : null,
      });
    }
  );

  // GET /api/v1/feedback/summary — summary above the list.
  fastify.get(
    '/summary',
    { preHandler: requirePermission('audit:view'), schema: { summary: 'Feedback summary' } },
    async (_request, reply) => {
      const [row] = await db
        .select({
          total: count(),
          avgRating: avg(sessionFeedback.rating),
          low: sql<number>`count(*) filter (where ${sessionFeedback.rating} <= 2)`,
          newCount: sql<number>`count(*) filter (where ${sessionFeedback.status} = 'new')`,
        })
        .from(sessionFeedback);

      return reply.send({
        total: Number(row?.total ?? 0),
        avgRating: row?.avgRating != null ? Number(row.avgRating) : null,
        low: Number(row?.low ?? 0),
        new: Number(row?.newCount ?? 0),
      });
    }
  );

  // PATCH /api/v1/feedback/:id — mark reviewed / to review.
  fastify.patch<{ Params: { id: string } }>(
    '/:id',
    { preHandler: requirePermission('audit:view'), schema: { summary: 'Change feedback status' } },
    async (request, reply) => {
      const status = (request.body as { status?: string } | undefined)?.status;
      if (status !== 'new' && status !== 'reviewed') {
        return reply.status(400).send({ error: 'status musi być new albo reviewed', code: 'invalid_feedback_status' });
      }
      const [entry] = await db
        .update(sessionFeedback)
        .set({
          status,
          reviewedBy: status === 'reviewed' ? request.user!.sub : null,
          reviewedAt: status === 'reviewed' ? new Date() : null,
        })
        .where(eq(sessionFeedback.id, Number(request.params.id)))
        .returning({ id: sessionFeedback.id, status: sessionFeedback.status });

      if (!entry) return reply.status(404).send({ error: 'Nie ma takiego wpisu', code: 'feedback_not_found' });
      return reply.send(entry);
    }
  );
};

export default feedbackRoutes;
