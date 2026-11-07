import type { FastifyPluginAsync } from 'fastify';
import { sql, eq, and, gte, lte, desc, asc, count, avg, sum, inArray, isNull, isNotNull } from 'drizzle-orm';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import {
  resolveViewer,
  listVisibilityCondition,
} from '../services/device-access.js';
import { db } from '../db/client.js';
import { devices, deviceSessions, users, devicePools} from '../db/schema.js';
import { getRedis } from '../messaging/redis.js';

const analyticsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // GET /api/v1/analytics/providers — health of connected providers, derived from
  // their heartbeats in Redis (there is no provider entity in the DB). A provider
  // with no devices still appears; "online" is whether its liveness key still lives.
  fastify.get(
    '/providers',
    { preHandler: requirePermission('device:view') },
    async () => {
      const redis = getRedis();
      const ids = await redis.smembers('mdf:providers');
      const providers: Array<Record<string, unknown> & { online: boolean }> = [];
      for (const id of ids) {
        const raw = await redis.get(`mdf:provider:${id}`);
        if (!raw) continue;
        let snap: Record<string, unknown>;
        try {
          snap = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          continue;
        }
        const online = (await redis.exists(`mdf:provider:${id}:alive`)) === 1;
        providers.push({ ...snap, online });
      }
      providers.sort((a, b) => String(a.providerId).localeCompare(String(b.providerId)));
      return { providers };
    }
  );

  // GET /api/v1/analytics/live — real-time stats
  fastify.get(
    '/live',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      // Analytics counts over the same table as the device list, so without
      // the same filter the dashboard would show serials of phones that don't
      // appear on the list.
      const range = listVisibilityCondition(await resolveViewer(request.user!));

      const [deviceStats] = await db
        .select({
          total: count(),
          online: sum(sql`CASE WHEN ${devices.status} = 'online' THEN 1 ELSE 0 END`),
          busy: sum(sql`CASE WHEN ${devices.status} = 'busy' THEN 1 ELSE 0 END`),
          offline: sum(sql`CASE WHEN ${devices.status} = 'offline' THEN 1 ELSE 0 END`),
        })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        // Retired phones are no longer part of the fleet — otherwise they
        // inflate Total and Offline, and the dashboard shows a different size
        // than the device list.
        .where(and(range, isNull(devices.retiredAt)));

      const activeSessions = await db
        .select({
          sessionId: deviceSessions.id,
          deviceSerial: devices.serial,
          deviceModel: devices.model,
          userName: users.name,
          userEmail: users.email,
          startedAt: deviceSessions.startedAt,
        })
        .from(deviceSessions)
        .innerJoin(devices, eq(deviceSessions.deviceId, devices.id))
        .innerJoin(users, eq(deviceSessions.userId, users.id))
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(and(eq(deviceSessions.status, 'active'), range));

      return reply.send({
        devices: {
          total: Number(deviceStats.total),
          online: Number(deviceStats.online ?? 0),
          busy: Number(deviceStats.busy ?? 0),
          offline: Number(deviceStats.offline ?? 0),
        },
        activeSessions: activeSessions.map((s) => ({
          ...s,
          durationSecs: Math.floor(
            (Date.now() - new Date(s.startedAt).getTime()) / 1000
          ),
        })),
      });
    }
  );

  // GET /api/v1/analytics/sessions?from=&to= — session statistics
  fastify.get(
    '/sessions',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      // Analytics counts over the same table as the device list, so without
      // the same filter the dashboard would show serials of phones that don't
      // appear on the list.
      const range = listVisibilityCondition(await resolveViewer(request.user!));

      const query = request.query as { from?: string; to?: string };
      const from = query.from
        ? new Date(query.from)
        : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000); // default 30 days
      const to = query.to ? new Date(query.to) : new Date();
      // Usage stats count sessions that ended AND those that timed out from
      // inactivity (timed_out) — otherwise abandoned sessions vanish from
      // totals, charts and rankings.
      const finished = inArray(deviceSessions.status, ['ended', 'timed_out']);

      // Summary stats
      const [summary] = await db
        .select({
          totalSessions: count(),
          avgDuration: avg(deviceSessions.durationSecs),
          // Median and p90 alongside the average, because the average is skewed
          // by a handful of long sessions (and timeouts cut at a fixed limit) —
          // the median says how long a typical session lasts, while p90 shows
          // the tail without drowning out the whole number.
          medianDuration: sql<number>`percentile_cont(0.5) WITHIN GROUP (ORDER BY ${deviceSessions.durationSecs})`,
          p90Duration: sql<number>`percentile_cont(0.9) WITHIN GROUP (ORDER BY ${deviceSessions.durationSecs})`,
          totalDuration: sum(deviceSessions.durationSecs),
          timedOut: sql<number>`count(*) FILTER (WHERE ${deviceSessions.status} = 'timed_out')`,
        })
        .from(deviceSessions)
        .innerJoin(devices, eq(deviceSessions.deviceId, devices.id))
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(
          and(
            range,
            finished,
            gte(deviceSessions.startedAt, from),
            lte(deviceSessions.startedAt, to)
          )
        );

      // Sessions per day
      const perDay = await db
        .select({
          date: sql<string>`DATE(${deviceSessions.startedAt})`.as('date'),
          count: count(),
          avgDuration: avg(deviceSessions.durationSecs),
        })
        .from(deviceSessions)
        .innerJoin(devices, eq(deviceSessions.deviceId, devices.id))
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(
          and(
            range,
            finished,
            gte(deviceSessions.startedAt, from),
            lte(deviceSessions.startedAt, to)
          )
        )
        .groupBy(sql`DATE(${deviceSessions.startedAt})`)
        .orderBy(sql`DATE(${deviceSessions.startedAt})`);

      // Fill days with no sessions with zeros — otherwise the chart shows only
      // days with activity (dead days vanish, and the bars aren't comparable
      // over time).
      const byDate = new Map(perDay.map((d) => [String(d.date), Number(d.count)]));
      const two = (n: number) => String(n).padStart(2, '0');
      const isoDay = (d: Date) =>
        `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
      const perDayFull: { date: string; count: number }[] = [];
      const cursor = new Date(from);
      cursor.setHours(0, 0, 0, 0);
      const endOfDay = new Date(to);
      endOfDay.setHours(0, 0, 0, 0);
      // Safeguard for "all" (a very early from) — at most ~a year of bars.
      for (let i = 0; cursor <= endOfDay && i < 400; cursor.setDate(cursor.getDate() + 1), i++) {
        perDayFull.push({ date: isoDay(cursor), count: byDate.get(isoDay(cursor)) ?? 0 });
      }

      return reply.send({
        period: { from: from.toISOString(), to: to.toISOString() },
        summary: {
          totalSessions: Number(summary.totalSessions),
          timedOutSessions: Number(summary.timedOut ?? 0),
          avgDurationSecs: Math.round(Number(summary.avgDuration ?? 0)),
          medianDurationSecs: Math.round(Number(summary.medianDuration ?? 0)),
          p90DurationSecs: Math.round(Number(summary.p90Duration ?? 0)),
          totalDurationHours: Math.round(
            Number(summary.totalDuration ?? 0) / 3600
          ),
        },
        perDay: perDayFull,
      });
    }
  );

  // GET /api/v1/analytics/top-devices — most used devices
  fastify.get(
    '/top-devices',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      // Analytics counts over the same table as the device list, so without
      // the same filter the dashboard would show serials of phones that don't
      // appear on the list.
      const range = listVisibilityCondition(await resolveViewer(request.user!));

      const query = request.query as { limit?: string; from?: string; to?: string };
      const limit = parseInt(query.limit ?? '10', 10);
      const from = query.from
        ? new Date(query.from)
        : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const to = query.to ? new Date(query.to) : new Date();

      const topDevices = await db
        .select({
          serial: devices.serial,
          model: devices.model,
          manufacturer: devices.manufacturer,
          osVersion: devices.osVersion,
          platform: devices.platform,
          formFactor: devices.formFactor,
          sessionCount: count(),
          totalDurationSecs: sum(deviceSessions.durationSecs),
        })
        .from(deviceSessions)
        .innerJoin(devices, eq(deviceSessions.deviceId, devices.id))
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(
          and(
            inArray(deviceSessions.status, ['ended', 'timed_out']),
            range,
            gte(deviceSessions.startedAt, from),
            lte(deviceSessions.startedAt, to)
          )
        )
        .groupBy(devices.serial, devices.model, devices.manufacturer, devices.osVersion, devices.platform, devices.formFactor)
        .orderBy(desc(count()))
        .limit(limit);

      return reply.send({
        topDevices: topDevices.map((d) => ({
          ...d,
          sessionCount: Number(d.sessionCount),
          totalDurationHours: Math.round(
            Number(d.totalDurationSecs ?? 0) / 3600
          ),
        })),
      });
    }
  );

  // GET /api/v1/analytics/top-users — most active users
  /**
   * The people ranking requires a separate permission.
   *
   * The rest of analytics describes HARDWARE — how many phones are free, how
   * loaded the farm is — and everyone working on it has reason to see that.
   * This route describes PEOPLE: who worked how much and for how long. The
   * `analytics:view` permission existed from the start and only two roles had
   * it, but the route asked for `device:view`, i.e. something everyone has —
   * including the `viewer` role, which can't even touch a phone.
   */
  fastify.get(
    '/top-users',
    { preHandler: requirePermission('analytics:view') },
    async (request, reply) => {
      // Analytics counts over the same table as the device list, so without
      // the same filter the dashboard would show serials of phones that don't
      // appear on the list.
      const range = listVisibilityCondition(await resolveViewer(request.user!));

      const query = request.query as { limit?: string; from?: string; to?: string };
      const limit = parseInt(query.limit ?? '10', 10);
      const from = query.from
        ? new Date(query.from)
        : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const to = query.to ? new Date(query.to) : new Date();

      const topUsers = await db
        .select({
          name: users.name,
          email: users.email,
          sessionCount: count(),
          totalDurationSecs: sum(deviceSessions.durationSecs),
        })
        .from(deviceSessions)
        .innerJoin(users, eq(deviceSessions.userId, users.id))
        .innerJoin(devices, eq(deviceSessions.deviceId, devices.id))
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(
          and(
            inArray(deviceSessions.status, ['ended', 'timed_out']),
            range,
            gte(deviceSessions.startedAt, from),
            lte(deviceSessions.startedAt, to)
          )
        )
        .groupBy(users.name, users.email)
        .orderBy(desc(sum(deviceSessions.durationSecs)))
        .limit(limit);

      return reply.send({
        topUsers: topUsers.map((u) => ({
          ...u,
          sessionCount: Number(u.sessionCount),
          // Seconds alongside rounded hours: with short, numerous sessions
          // "16h" loses everything under an hour — the dashboard formats this
          // to minutes.
          totalDurationSecs: Number(u.totalDurationSecs ?? 0),
          totalDurationHours: Math.round(
            Number(u.totalDurationSecs ?? 0) / 3600
          ),
        })),
      });
    }
  );

  // GET /api/v1/analytics/utilization — device utilization rate
  fastify.get(
    '/utilization',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      // Analytics counts over the same table as the device list, so without
      // the same filter the dashboard would show serials of phones that don't
      // appear on the list.
      const range = listVisibilityCondition(await resolveViewer(request.user!));

      const [totalDevices] = await db
        .select({ count: count() })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(and(range, isNull(devices.retiredAt)));

      const [busyNow] = await db
        .select({ count: count() })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(and(eq(devices.status, 'busy'), range, isNull(devices.retiredAt)));

      // Devices not used in last 7 days
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const unusedDevices = await db
        .select({
          serial: devices.serial,
          model: devices.model,
          lastHeartbeat: devices.lastHeartbeat,
        })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(
          and(
            sql`${devices.id} NOT IN (
            SELECT DISTINCT ${deviceSessions.deviceId} FROM ${deviceSessions}
            WHERE ${deviceSessions.startedAt} >= ${sevenDaysAgo}
          )`,
            range,
            // Retired phones by definition have no recent sessions — without
            // this they'd hang permanently as "retirement candidates".
            isNull(devices.retiredAt)
          )
        )
        .limit(20);

      return reply.send({
        totalDevices: Number(totalDevices.count),
        busyNow: Number(busyNow.count),
        utilizationPercent:
          totalDevices.count > 0
            ? Math.round((Number(busyNow.count) / Number(totalDevices.count)) * 100)
            : 0,
        unusedLast7Days: unusedDevices,
      });
    }
  );

  // GET /api/v1/analytics/fleet-health — connectivity breakdown, SIM coverage,
  // battery "bottom of the table". Describes HARDWARE (not people), so device:view.
  fastify.get(
    '/fleet-health',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      // Same visibility filter as the device list — see /live.
      const range = listVisibilityCondition(await resolveViewer(request.user!));
      // Retired phones are no longer part of the fleet — as in /live and /utilization.
      const active = and(range, isNull(devices.retiredAt));

      // Connectivity breakdown. "Offline" and "unauthorized" are two different
      // actions — check the cable vs. tap the phone's screen — so we count them
      // separately. A phone waiting for debugging approval has status 'offline'
      // but connection_state = 'unauthorized'; we don't want to confuse it with
      // a dead one.
      const [conn] = await db
        .select({
          total: count(),
          online: sum(sql`CASE WHEN ${devices.status} = 'online' THEN 1 ELSE 0 END`),
          busy: sum(sql`CASE WHEN ${devices.status} = 'busy' THEN 1 ELSE 0 END`),
          unauthorized: sum(
            sql`CASE WHEN ${devices.connectionState} = 'unauthorized' THEN 1 ELSE 0 END`
          ),
          offline: sum(
            sql`CASE WHEN ${devices.status} = 'offline' AND ${devices.connectionState} IS DISTINCT FROM 'unauthorized' THEN 1 ELSE 0 END`
          ),
        })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(active);

      // SIM coverage is counted only over phones we have a READING from
      // (sim != null). An offline phone we never polled isn't counted as
      // "no card" — otherwise coverage would be lowered by missing data, not
      // missing SIMs.
      const [simRow] = await db
        .select({
          known: sum(sql`CASE WHEN ${devices.sim} IS NOT NULL THEN 1 ELSE 0 END`),
          withSim: sum(
            sql`CASE WHEN (${devices.sim}->>'hasCard')::boolean THEN 1 ELSE 0 END`
          ),
        })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(active);

      // "Bottom of the table" — the five phones with the lowest battery. This
      // is a RANKING, not an alarm (a hard threshold is handled by alerts): it
      // always shows something and tells you where to go with a charger before
      // the battery drops to the alert threshold.
      const watchlist = await db
        .select({
          serial: devices.serial,
          model: devices.model,
          batteryLevel: devices.batteryLevel,
          batteryPowered: devices.batteryPowered,
          batteryTemperature: devices.batteryTemperature,
          storageUsedPercent: devices.storageUsedPercent,
        })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(and(active, isNotNull(devices.batteryLevel)))
        .orderBy(asc(devices.batteryLevel))
        .limit(5);

      const known = Number(simRow.known ?? 0);
      const withSim = Number(simRow.withSim ?? 0);

      return reply.send({
        connection: {
          total: Number(conn.total),
          online: Number(conn.online ?? 0),
          busy: Number(conn.busy ?? 0),
          offline: Number(conn.offline ?? 0),
          unauthorized: Number(conn.unauthorized ?? 0),
        },
        sim: {
          known,
          withSim,
          percent: known > 0 ? Math.round((withSim / known) * 100) : null,
        },
        watchlist,
      });
    }
  );

  // GET /api/v1/analytics/fleet-composition — what the fleet is made of:
  // distribution of models and Android versions. Describes HARDWARE, so device:view.
  // Changes rarely (someone adds/retires a phone), so the dashboard reads it
  // once, not in a "now" refresh loop.
  fastify.get(
    '/fleet-composition',
    { preHandler: requirePermission('device:view') },
    async (request, reply) => {
      // Same visibility filter as the device list — see /live.
      const range = listVisibilityCondition(await resolveViewer(request.user!));
      const active = and(range, isNull(devices.retiredAt));

      const byModel = await db
        .select({ label: devices.model, count: count() })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(active)
        .groupBy(devices.model)
        .orderBy(desc(count()))
        // The few most common models; the rest is a long tail of single units.
        .limit(8);

      const byOs = await db
        // Per platform: iOS 17 and Android 17 are different systems, not one bucket.
        .select({ label: devices.osVersion, platform: devices.platform, count: count() })
        .from(devices)
        .leftJoin(devicePools, eq(devicePools.id, devices.poolId))
        .where(active)
        .groupBy(devices.platform, devices.osVersion)
        .orderBy(desc(count()));

      return reply.send({
        byModel: byModel.map((r) => ({ label: r.label, count: Number(r.count) })),
        byOs: byOs.map((r) => ({ label: r.label, platform: r.platform, count: Number(r.count) })),
      });
    }
  );
};

export default analyticsRoutes;
