import type { FastifyRequest, FastifyReply } from 'fastify';
import { writeAuditLog } from '../services/audit.service.js';
import { getClientIp } from './auth.js';

/**
 * Audit logging hook — logs all mutating API requests (POST/PUT/PATCH/DELETE).
 * Attach as onResponse hook to API routes.
 */
export async function auditHook(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  // Only log mutating requests
  const method = request.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;

  // Only log successful or client-error requests (not 5xx)
  if (reply.statusCode >= 500) return;

  const route = request.routeOptions?.url ?? request.url;
  const action = `${method} ${route}`;

  try {
    await writeAuditLog({
      userId: request.user?.sub,
      userEmail: request.user?.email,
      action,
      resourceType: extractResourceType(route),
      resourceId: extractResourceId(request.url, route),
      details: {
        statusCode: reply.statusCode,
        responseTime: reply.elapsedTime,
      },
      ipAddress: getClientIp(request),
      userAgent: request.headers['user-agent'],
    });
  } catch (err) {
    request.log.error({ err }, 'Failed to write audit log');
  }
}

function extractResourceType(route: string): string {
  // /api/v1/devices/:serial/control → devices
  const parts = route.split('/').filter(Boolean);
  // Skip 'api' and 'v1'
  const idx = parts.indexOf('v1');
  return parts[idx + 1] ?? 'unknown';
}

function extractResourceId(url: string, route: string): string | undefined {
  // Match dynamic segments like :serial, :id
  const routeParts = route.split('/');
  const urlParts = url.split('?')[0].split('/');

  for (let i = 0; i < routeParts.length; i++) {
    if (routeParts[i]?.startsWith(':')) {
      return urlParts[i];
    }
  }
  return undefined;
}
