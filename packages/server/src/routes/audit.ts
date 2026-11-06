import type { FastifyPluginAsync } from 'fastify';
import { and, desc, eq, gte, lte, lt, like, inArray, sql, type SQL } from 'drizzle-orm';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { db } from '../db/client.js';
import { auditLogs, devices, users } from '../db/schema.js';

/**
 * Condition that filters raw HTTP routes (`POST /api/v1/...`) out from semantic
 * events (`device.control.release`). The general audit hook records EVERY
 * state-changing request as `${method} ${route}` — and these are almost always
 * a worse twin of the semantic event and flood the log (typing text is one
 * request per character). We hide them by default; `kind=all` shows everything.
 * The regex works on old and new rows alike, without changing what's recorded.
 */
const SEMANTIC_ONLY = sql`${auditLogs.action} !~ '^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) '`;

/**
 * Usage log.
 *
 * Events had long been recorded, but there was no way to read them — the data
 * sat in a table reachable only via SQL, and the `audit:view` permission wasn't
 * used by anything. A log nobody looks at answers no question.
 *
 * The questions it should answer: who used the farm, from which phone and what
 * they did on it. Hence filters by person, device, event kind and date range.
 */

/** Largest page size — the log grows faster than anything else. */
const MAX_LIMIT = 200;

const auditRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // GET /api/v1/audit
  fastify.get(
    '/',
    {
      preHandler: requirePermission('audit:view'),
      schema: {
        summary: 'Usage log',
        description:
          'Events from the farm: logins, device acquisitions, operations on ' +
          'phones. Filters: person, device, event kind, date range.',
      },
    },
    async (request, reply) => {
      const q = request.query as Record<string, string | undefined>;

      const conditions: SQL[] = [];
      if (q.email) conditions.push(like(auditLogs.userEmail, `%${q.email}%`));
      if (q.serial) conditions.push(eq(auditLogs.resourceId, q.serial));
      if (q.action) conditions.push(like(auditLogs.action, `${q.action}%`));
      if (q.from) conditions.push(gte(auditLogs.timestamp, new Date(q.from)));
      if (q.to) conditions.push(lte(auditLogs.timestamp, new Date(q.to)));

      // Semantic layer only by default; `kind=all` reveals raw routes.
      if (q.kind !== 'all') conditions.push(SEMANTIC_ONLY);

      // Pagination by id, not by page number: the log grows while you browse,
      // so an offset would miss and duplicate rows.
      if (q.before) conditions.push(lt(auditLogs.id, Number(q.before)));

      const limit = Math.min(Number(q.limit) || 50, MAX_LIMIT);

      // The phone's custom name alongside the serial — `RZCW82JZ5EK` alone says
      // nothing without a cheat sheet. `null` when the device has no human name
      // or the row isn't about a device; the UI then shows the serial alone (no
      // duplication).
      const deviceName = sql<string | null>`coalesce(nullif(${devices.metadata} ->> 'customName', ''), ${devices.marketName}, ${devices.model})`;

      const entriesList = await db
        .select({
          id: auditLogs.id,
          timestamp: auditLogs.timestamp,
          userEmail: auditLogs.userEmail,
          // The login name (the "Name" field, e.g. `xnuck` here) — more
          // readable than the address; the log keeps only the email, so we
          // pull it from the account.
          userName: users.name,
          action: auditLogs.action,
          resourceType: auditLogs.resourceType,
          resourceId: auditLogs.resourceId,
          details: auditLogs.details,
          ipAddress: auditLogs.ipAddress,
          deviceName: deviceName,
        })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.userId))
        // Serials are unique, so we join by serial — this also covers raw
        // device routes (`resourceType='devices'`) when someone enables `kind=all`.
        .leftJoin(
          devices,
          and(
            inArray(auditLogs.resourceType, ['device', 'devices']),
            eq(devices.serial, auditLogs.resourceId)
          )
        )
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(auditLogs.id))
        .limit(limit + 1);

      const hasMore = entriesList.length > limit;
      const page = hasMore ? entriesList.slice(0, limit) : entriesList;

      return reply.send({
        entries: page,
        nextBefore: hasMore ? page[page.length - 1].id : null,
      });
    }
  );

  // GET /api/v1/audit/actions — event kinds for the filter
  fastify.get(
    '/actions',
    {
      preHandler: requirePermission('audit:view'),
      schema: {
        summary: 'Event kinds in the log',
        description:
          'The list of names appearing in the log — the UI builds the filter ' +
          'from it instead of keeping its own copy that drifts out of sync with the code.',
      },
    },
    async (_request, reply) => {
      // No raw HTTP routes — the kind filter cares about named events, not
      // every possible API route (those are hidden by default in the list anyway).
      const kinds = await db
        .selectDistinct({ action: auditLogs.action })
        .from(auditLogs)
        .where(SEMANTIC_ONLY)
        .orderBy(auditLogs.action);

      return reply.send({ actions: kinds.map((r) => r.action) });
    }
  );

  /**
   * Summary of connection-problem symptoms.
   *
   * The list of individual events answers "what happened yesterday at 14:20".
   * The decision whether to build anything further — an on-phone agent, or
   * buying a hub with switchable power — is made from the DISTRIBUTION: how
   * often the transport hung (a computer fixes that) versus how often the phone
   * dropped off the bus (no command fixes that).
   */
  fastify.get<{ Querystring: { days?: string } }>(
    '/connection-summary',
    {
      preHandler: requirePermission('audit:view'),
      schema: {
        summary: 'Distribution of connection-problem symptoms',
        description:
          'Counts connection-state transitions for phones over a given period. ' +
          '`removed` means dropping off the USB bus, `offline` — a hung ' +
          'transport, `unauthorized` — no approval on the phone.',
      },
    },
    async (request, reply) => {
      const days = Math.min(Math.max(parseInt(request.query.days ?? '7', 10) || 7, 1), 90);
      const od = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      const rows = await db
        .select({ details: auditLogs.details, resourceId: auditLogs.resourceId })
        .from(auditLogs)
        .where(and(eq(auditLogs.action, 'device.connection'), gte(auditLogs.timestamp, od)));

      const transitions: Record<string, number> = {};
      const byDevice: Record<string, number> = {};

      for (const w of rows) {
        const d = (w.details ?? {}) as { from?: string | null; to?: string };
        const key = `${d.from ?? 'brak'} → ${d.to ?? '?'}`;
        transitions[key] = (transitions[key] ?? 0) + 1;
        if (w.resourceId) byDevice[w.resourceId] = (byDevice[w.resourceId] ?? 0) + 1;
      }

      return reply.send({
        days: days,
        total: rows.length,
        transitions: Object.fromEntries(
          Object.entries(transitions).sort(([, a], [, b]) => b - a)
        ),
        byDevice: Object.fromEntries(
          Object.entries(byDevice).sort(([, a], [, b]) => b - a)
        ),
      });
    }
  );
};

export default auditRoutes;
