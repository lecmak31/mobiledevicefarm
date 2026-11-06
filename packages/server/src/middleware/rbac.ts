import type { FastifyRequest, FastifyReply } from 'fastify';
import { roleHasPermission, type UserRole } from '@mdf/shared';

/**
 * Role permission check.
 *
 * The rule lives in the shared package so the UI can't drift from the server and
 * promise actions the API won't allow.
 */
export function hasPermission(role: UserRole, permission: string): boolean {
  return roleHasPermission(role, permission);
}

/**
 * Create a Fastify preHandler that checks for required permission.
 */
export function requirePermission(permission: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.user) {
      return reply.status(401).send({ error: 'Authentication required' });
    }

    if (!hasPermission(request.user.role, permission)) {
      return reply.status(403).send({
        error: 'Insufficient permissions',
        required: permission,
        role: request.user.role,
      });
    }
  };
}
