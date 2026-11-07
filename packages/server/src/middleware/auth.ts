import type { FastifyRequest, FastifyReply } from 'fastify';
import { verifyToken, validateApiToken, getPasswordEpoch } from '../services/auth.service.js';
import type { JwtPayload } from '../services/auth.service.js';

// Extend FastifyRequest to include user
declare module 'fastify' {
  interface FastifyRequest {
    user?: JwtPayload;
  }
}

/**
 * Paths reachable despite the forced-password-change lock.
 *
 * Without /me and /refresh the UI couldn't even show the change-password screen,
 * and without /logout the user would be trapped in the session.
 */
const ALLOWED_WHILE_LOCKED = new Set([
  '/api/v1/auth/change-password',
  '/api/v1/auth/logout',
  '/api/v1/auth/refresh',
  '/api/v1/auth/me',
]);

/**
 * Authentication middleware.
 * Checks Bearer token (JWT or API token) from Authorization header,
 * or JWT from cookie.
 */
export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const authHeader = request.headers.authorization;
  const cookieToken = request.cookies?.mdf_access_token;

  let token: string | undefined;
  let isApiToken = false;

  if (authHeader?.startsWith('Bearer ')) {
    token = authHeader.slice(7);
  } else if (cookieToken) {
    token = cookieToken;
  }

  if (!token) {
    return reply.status(401).send({ error: 'Authentication required', code: 'auth_required' });
  }

  // Try JWT first
  let payload: JwtPayload | null = null;
  try {
    payload = verifyToken(token);
  } catch {
    // Not a valid JWT — try API token
    isApiToken = true;
  }

  if (isApiToken) {
    payload = await validateApiToken(token);
  }

  if (!payload) {
    return reply.status(401).send({ error: 'Invalid or expired token', code: 'invalid_token' });
  }

  request.user = payload;

  // A JWT older than the account's password "epoch" = a session from before a
  // password change/reset. (An API token has no `pca` — it reads account state
  // from the database on every request anyway.)
  if (!isApiToken && payload.pca !== undefined) {
    const epoch = await getPasswordEpoch(payload.sub);
    if (epoch !== null && payload.pca < epoch) {
      return reply.status(401).send({
        error: 'Sesja wygasła — zaloguj się ponownie',
        code: 'password_changed',
      });
    }
  }

  // An account with a forced password change can do nothing but perform it. The
  // check is SHARED across both authentication methods — when it lived only in the
  // JWT branch, an API token issued before the flag was set bypassed the lock and
  // the account kept working despite the locked UI.
  if (
    payload.mustChangePassword &&
    !ALLOWED_WHILE_LOCKED.has(request.url.split('?')[0])
  ) {
    return reply.status(403).send({
      error: 'Zmiana hasła jest wymagana przed dalszą pracą',
      code: 'password_change_required',
    });
  }
}

/**
 * Get real client IP considering proxy headers.
 * Fastify trustProxy must be enabled for X-Forwarded-For to work.
 */
export function getClientIp(request: FastifyRequest): string {
  return request.ip;
}
