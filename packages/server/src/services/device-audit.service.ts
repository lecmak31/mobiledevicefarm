import { and, desc, eq } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import { db } from '../db/client.js';
import { deviceSessions, devices } from '../db/schema.js';
import { writeAuditLog } from './audit.service.js';
import { getClientIp } from '../middleware/auth.js';

/**
 * Recording an operation performed on a device.
 *
 * The generic audit hook records every state-changing request, but under the raw
 * HTTP route name and with no details. Answering "who took a file off this phone"
 * would mean knowing the route names and having nothing to read but the response
 * code — so operations where data leaves the device get their own name and body.
 *
 * We attach the session id to the entry: without it, "what did this person do on
 * this phone on Tuesday" requires stitching events together by timestamp.
 */
export async function auditDeviceAction(
  request: FastifyRequest,
  serial: string,
  action: string,
  details: Record<string, unknown> = {}
): Promise<void> {
  try {
    const [row] = await db
      .select({ sessionId: deviceSessions.id })
      .from(deviceSessions)
      .innerJoin(devices, eq(devices.id, deviceSessions.deviceId))
      .where(
        and(
          eq(devices.serial, serial),
          eq(deviceSessions.userId, request.user!.sub),
          eq(deviceSessions.status, 'active')
        )
      )
      .orderBy(desc(deviceSessions.startedAt))
      .limit(1);

    await writeAuditLog({
      userId: request.user!.sub,
      userEmail: request.user!.email,
      action,
      resourceType: 'device',
      resourceId: serial,
      details: { ...details, sessionId: row?.sessionId ?? null },
      ipAddress: getClientIp(request),
      userAgent: request.headers['user-agent'],
    });
  } catch {
    // Auditing must not break the operation it describes — otherwise a failure to
    // write the log would take away the tester's ability to work.
  }
}

/**
 * Shortens the body of a shell command for logging.
 *
 * Commands can be long (piped `dumpsys`), and the log should stay readable.
 * We keep the beginning, since that's what says what happened.
 */
export function truncateCommand(command: string, limit = 300): string {
  const one = command.replace(/\s+/g, ' ').trim();
  return one.length > limit ? `${one.slice(0, limit)}…` : one;
}
