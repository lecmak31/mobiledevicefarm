import { readFileSync } from 'node:fs';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import { env } from './config/env.js';
import healthRoutes from './routes/health.js';
import publicInfoRoutes from './routes/public-info.js';
import { registerWebApp } from './web-app.js';
import authRoutes from './routes/auth.js';
import deviceRoutes from './routes/devices.js';
import iosRoutes from './routes/ios.js';
import userRoutes from './routes/users.js';
import eventRoutes from './routes/events.js';
import analyticsRoutes from './routes/analytics.js';
import teamRoutes from './routes/teams.js';
import poolRoutes from './routes/pools.js';
import adbKeyRoutes from './routes/adb-keys.js';
import tokenRoutes from './routes/tokens.js';
import settingsRoutes from './routes/settings.js';
import artifactRoutes from './routes/artifacts.js';
import auditRoutes from './routes/audit.js';
import feedbackRoutes from './routes/feedback.js';
import alertRoutes from './routes/alerts.js';
import { pruneArtifacts } from './services/artifact.service.js';
import bookingRoutes from './routes/bookings.js';
import { runBookingScheduler } from './services/booking.service.js';
import { httpRequestsTotal, httpRequestDuration } from './telemetry/metrics.js';
import { auditHook } from './middleware/audit.js';
import { startDeviceSubscriber } from './messaging/device-subscriber.js';
import { registerOpenApi } from './docs/openapi.js';
import { isDeviceSerial } from './provider-url.js';

/**
 * Loads the certificate if the farm is to run over https.
 *
 * Both files or neither: a cert without a key is config that looks enabled but
 * doesn't work — better to say so right at startup than leave the farm on http
 * and make someone guess why the phone shows no video.
 */
function tlsOptions(): { key: Buffer; cert: Buffer } | null {
  const { TLS_CERT, TLS_KEY } = env;
  if (!TLS_CERT && !TLS_KEY) return null;
  if (!TLS_CERT || !TLS_KEY) {
    throw new Error('TLS_CERT and TLS_KEY must be provided together or not at all');
  }
  return { key: readFileSync(TLS_KEY), cert: readFileSync(TLS_CERT) };
}

export async function buildApp() {
  const tls = tlsOptions();
  const fastify = Fastify({
    ...(tls ? { https: tls } : {}),
    logger: {
      level: env.NODE_ENV === 'production' ? 'info' : 'debug',
      transport:
        env.NODE_ENV === 'development'
          ? { target: 'pino-pretty', options: { colorize: true } }
          : undefined,
    },
    // Trust proxy — required for correct client IP behind nginx/load balancer
    trustProxy: true,
  });

  /**
   * Empty body with a JSON header.
   *
   * A dozen routes (acquire device, rotate screen, panels) take no data. A
   * client that still sends `Content-Type: application/json` — i.e. every
   * `curl -X POST -H ...` from the CI instructions — got a 400 "Body cannot be
   * empty", and that BEFORE anyone checked permissions. An empty body here just
   * means "no data".
   */
  fastify.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (_request, content, done) => {
      const text = (content as string).trim();
      if (text.length === 0) return done(null, {});
      try {
        done(null, JSON.parse(text));
      } catch (err) {
        (err as any).statusCode = 400;
        done(err as Error, undefined);
      }
    }
  );

  /**
   * Multipart (uploading APKs and files to the phone) flows as a RAW stream
   * straight to the provider — the server doesn't buffer the body. Without a
   * registered parser Fastify rejected such requests as 415 "Unsupported Media
   * Type" before the route could forward them. We don't read the stream
   * (`request.raw` stays untouched for forwarding on).
   */
  fastify.addContentTypeParser('multipart/form-data', (_request, payload, done) => {
    done(null, payload);
  });

  /**
   * Raw binary stream (e.g. an .ipa from the iOS Apps tab) — we leave
   * `request.raw` untouched to forward to the provider, like multipart.
   */
  fastify.addContentTypeParser('application/octet-stream', (_request, payload, done) => {
    done(null, payload);
  });

  // Cookie support for refresh tokens
  // Before the routes — otherwise the plugin won't see them.
  await registerOpenApi(fastify);

  await fastify.register(cookie);

  // CORS — allow configurable origins for server-hosted deployment
  await fastify.register(cors, {
    origin: env.CORS_ORIGIN === '*'
      ? true
      : env.CORS_ORIGIN.split(',').map((s) => s.trim()),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  await fastify.register(helmet, {
    contentSecurityPolicy: false,
  });

  // Rate limiting per client IP (trustProxy ensures real IP)
  await fastify.register(rateLimit, {
    max: 1000,
    timeWindow: '1 minute',
    keyGenerator: (request) => request.ip,
  });

  // Request metrics
  fastify.addHook('onResponse', (request, reply, done) => {
    const route = request.routeOptions?.url ?? request.url;
    httpRequestsTotal
      .labels(request.method, route, String(reply.statusCode))
      .inc();
    httpRequestDuration
      .labels(request.method, route)
      .observe(reply.elapsedTime / 1000);
    done();
  });

  // Health & metrics routes (no auth required)
  await fastify.register(healthRoutes);

  // Farm version and announcement — no auth, since the login screen needs them
  // too. Registered OUTSIDE the protected group, not next to it by mistake.
  await fastify.register(publicInfoRoutes, { prefix: '/api/v1/public' });

  // Web UI last: the "unknown route" handler must already see all API routes so
  // it doesn't cover them with the HTML page.
  await registerWebApp(fastify);

  // Auth routes
  await fastify.register(authRoutes, { prefix: '/api/v1/auth' });

  // Protected API routes with audit logging
  await fastify.register(
    async (api) => {
      // Audit hook for all mutating requests under /api/v1
      api.addHook('onResponse', auditHook);

      // A device serial in the path goes on into requests to the provider APIs,
      // which trust the server; one that could change their path stops here,
      // before any permission check or handler (see provider-url.ts).
      api.addHook('preValidation', async (request, reply) => {
        const serial = (request.params as { serial?: unknown } | undefined)?.serial;
        if (serial !== undefined && !isDeviceSerial(serial)) {
          return reply.status(400).send({ error: 'Invalid device serial', code: 'invalid_serial' });
        }
      });

      await api.register(deviceRoutes, { prefix: '/devices' });
      await api.register(iosRoutes, { prefix: '/ios' });
      await api.register(userRoutes, { prefix: '/users' });
      await api.register(eventRoutes, { prefix: '/events' });
      await api.register(analyticsRoutes, { prefix: '/analytics' });
      await api.register(teamRoutes, { prefix: '/teams' });
      await api.register(poolRoutes, { prefix: '/pools' });
      await api.register(adbKeyRoutes, { prefix: '/user/adb-keys' });
      await api.register(tokenRoutes, { prefix: '/user/tokens' });
      await api.register(settingsRoutes, { prefix: '/settings' });
      await api.register(artifactRoutes, { prefix: '/artifacts' });
      await api.register(auditRoutes, { prefix: '/audit' });
      await api.register(feedbackRoutes, { prefix: '/feedback' });
      await api.register(alertRoutes, { prefix: '/alerts' });
      await api.register(bookingRoutes, { prefix: '/bookings' });
    },
    { prefix: '/api/v1' }
  );

  // Clean up stale sessions on startup and periodically
  if (env.NODE_ENV !== 'test') {
    const cleanStaleSessions = async () => {
      const { expireIdleSessions } = await import(
        './services/session-timeout.service.js'
      );
      const closed = await expireIdleSessions();
      if (closed > 0) {
        fastify.log.info({ count: closed }, 'Cleaned stale sessions');
      }
    };

    // Mark devices as offline if no heartbeat for 30s
    const markOfflineDevices = async () => {
      const { devices } = await import('./db/schema.js');
      const { and, lt, ne } = await import('drizzle-orm');
      const { db } = await import('./db/client.js');
      const threshold = new Date(Date.now() - 15_000); // 15 seconds
      const staleDevices = await db
        .update(devices)
        .set({ status: 'offline', updatedAt: new Date() })
        .where(and(
          ne(devices.status, 'offline'),
          lt(devices.lastHeartbeat, threshold)
        ))
        .returning({ serial: devices.serial });
      if (staleDevices.length > 0) {
        fastify.log.info({ devices: staleDevices.map(d => d.serial) }, 'Marked devices offline (no heartbeat)');
      }
    };

    // Bookings need enforcing, otherwise they're just a calendar entry: when a
    // booking window arrives, the device is taken from whoever holds it ad hoc.
    // Every 30s, because a minute's delay in handing over the device is already
    // felt by the person who booked it.
    const tickBookings = async () => {
      try {
        const report = await runBookingScheduler();
        if (report.activated.length || report.completed.length || report.expired.length) {
          fastify.log.info(report, 'Booking scheduler tick');
        }
      } catch (err) {
        fastify.log.error({ err }, 'Booking scheduler failed');
      }
    };

    fastify.addHook('onReady', async () => {
      await cleanStaleSessions();
      await markOfflineDevices();
      await tickBookings();
      // Every 15 s: the operator's screen counts down to the second and leaves at
      // zero, so a 5-minute sweep left the phone held (and the countdown at 0:00)
      // for up to five more minutes. The query is one indexed select.
      setInterval(cleanStaleSessions, 15_000);
      setInterval(markOfflineDevices, 5_000); // every 5s

    /**
     * We evaluate alerts once a minute.
     *
     * More often makes no sense: the provider reads phone health every ~60s, so
     * faster runs would look at the same numbers.
     */
    const checkAlerts = async () => {
      const { evaluateDeviceAlerts } = await import(
        './services/device-alerts.service.js'
      );
      const report = await evaluateDeviceAlerts();
      if (report.opened > 0 || report.closed > 0) {
        fastify.log.info(report, 'Farm alerts updated');
      }
    };
    void checkAlerts();
    setInterval(checkAlerts, 60_000);
      setInterval(tickBookings, 30_000); // every 30s

      // Artifact retention once a day. Without it the disk fills up, just more
      // slowly — and you first notice when it's already too late.
      const pruneOldArtifacts = async () => {
        try {
          const removed = await pruneArtifacts();
          if (removed > 0) fastify.log.info({ removed }, 'Removed old artifacts');
        } catch (err) {
          fastify.log.error({ err }, 'Artifact retention failed');
        }
      };
      void pruneOldArtifacts();
      setInterval(pruneOldArtifacts, 24 * 60 * 60 * 1000);
    });
  }

  // Start Redis subscriber for device state updates (only if not in test)
  if (env.NODE_ENV !== 'test') {
    fastify.addHook('onReady', async () => {
      const stopSubscriber = await startDeviceSubscriber();
      fastify.addHook('onClose', async () => {
        stopSubscriber();
      });
    });
  }

  return fastify;
}
