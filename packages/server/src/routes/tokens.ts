import type { FastifyPluginAsync } from 'fastify';
import { eq, and, desc } from 'drizzle-orm';
import { authenticate, getClientIp } from '../middleware/auth.js';
import { db } from '../db/client.js';
import { accessTokens } from '../db/schema.js';
import { writeAuditLog } from '../services/audit.service.js';
import { issueApiToken } from '../services/auth.service.js';

/**
 * API tokens — the entry point for automation.
 *
 * Without them the farm can't be used from CI: token verification had long
 * existed in the code, but there was no way to obtain any token.
 *
 * A token inherits its owner's permissions and can't do more than that owner
 * can do in the UI. In particular, managing tokens themselves is blocked — a
 * token can't issue another token or revoke an existing one, since a stolen
 * secret could then grant itself lasting access independent of the original.
 */

/** The longest a token may live. A non-expiring secret in CI is a secret forever. */
const MAX_TTL_DAYS = 365;
const DEFAULT_TTL_DAYS = 90;

const tokenRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // A token doesn't manage tokens — see the note in the header.
  fastify.addHook('preHandler', async (request, reply) => {
    if (request.user?.viaApiToken) {
      return reply.status(403).send({
        error: 'Tokenami API można zarządzać wyłącznie po zalogowaniu',
        code: 'session_required',
      });
    }
  });

  // GET /api/v1/user/tokens
  fastify.get('/', async (request, reply) => {
    const tokens = await db
      .select({
        id: accessTokens.id,
        title: accessTokens.title,
        lastUsedAt: accessTokens.lastUsedAt,
        expiresAt: accessTokens.expiresAt,
        createdAt: accessTokens.createdAt,
      })
      .from(accessTokens)
      .where(eq(accessTokens.userId, request.user!.sub))
      .orderBy(desc(accessTokens.createdAt));

    // The secret isn't even in the DB — the list carries only metadata.
    return reply.send({ tokens });
  });

  // POST /api/v1/user/tokens
  fastify.post(
    '/',
    {
      schema: {
        summary: 'Issue an API token',
        description:
          'The secret is returned ONLY in this response — we store only its ' +
          'hash in the DB, so it cannot be read back later.\n\n' +
          'Requires a logged-in session: a token cannot issue another token.',
        body: {
          type: 'object',
          required: ['title'],
          properties: {
            title: { type: 'string', description: 'A name that makes later revocation easier.' },
            expiresInDays: {
              type: 'integer',
              minimum: 1,
              maximum: 365,
              default: 90,
            },
          },
        },
      },
    },
    async (request, reply) => {
    const { title, expiresInDays } = (request.body ?? {}) as {
      title?: string;
      expiresInDays?: number;
    };

    if (!title?.trim()) {
      return reply.status(400).send({ error: 'title jest wymagany', code: 'title_required' });
    }

    const days = expiresInDays ?? DEFAULT_TTL_DAYS;
    if (!Number.isInteger(days) || days < 1 || days > MAX_TTL_DAYS) {
      return reply.status(400).send({
        error: `expiresInDays musi być liczbą z zakresu 1–${MAX_TTL_DAYS}`,
        code: 'invalid_token_ttl',
        params: { maxDays: MAX_TTL_DAYS },
      });
    }

    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
    const issued = await issueApiToken(request.user!.sub, title.trim(), expiresAt);

    await writeAuditLog({
      userId: request.user!.sub,
      userEmail: request.user!.email,
      action: 'token.create',
      resourceType: 'access_token',
      resourceId: issued.id,
      details: { title: title.trim(), expiresAt: expiresAt.toISOString() },
      ipAddress: getClientIp(request),
      userAgent: request.headers['user-agent'],
    });

    return reply.status(201).send({
      id: issued.id,
      title: title.trim(),
      // The only moment the secret is visible — the DB has only the hash.
      token: issued.token,
      expiresAt,
      createdAt: issued.createdAt,
    });
    }
  );

  // DELETE /api/v1/user/tokens/:id
  fastify.delete<{ Params: { id: string } }>('/:id', async (request, reply) => {
    const [deleted] = await db
      .delete(accessTokens)
      .where(
        and(
          eq(accessTokens.id, request.params.id),
          eq(accessTokens.userId, request.user!.sub)
        )
      )
      .returning({ id: accessTokens.id, title: accessTokens.title });

    if (!deleted) {
      return reply.status(404).send({ error: 'Token nie znaleziony', code: 'token_not_found' });
    }

    await writeAuditLog({
      userId: request.user!.sub,
      userEmail: request.user!.email,
      action: 'token.revoke',
      resourceType: 'access_token',
      resourceId: deleted.id,
      details: { title: deleted.title },
      ipAddress: getClientIp(request),
      userAgent: request.headers['user-agent'],
    });

    return reply.send({ message: 'Token odwołany' });
  });
};

export default tokenRoutes;
