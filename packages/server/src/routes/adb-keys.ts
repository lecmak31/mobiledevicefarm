import type { FastifyPluginAsync } from 'fastify';
import { eq, and } from 'drizzle-orm';
import { authenticate, getClientIp } from '../middleware/auth.js';
import { db } from '../db/client.js';
import { adbKeys } from '../db/schema.js';
import { writeAuditLog } from '../services/audit.service.js';
import { parseAdbPublicKey, InvalidAdbKeyError } from '@mdf/shared/adb-key';

/**
 * A user's ADB public keys.
 *
 * Everyone manages only their own keys — there's no admin path here, and there
 * shouldn't be: someone else's machine key in the wrong hands is shell access
 * to a phone under someone else's identity. An admin who needs to revoke
 * someone's access deactivates the account, rather than swapping keys.
 *
 * The private key is never here — the user sends only the contents of
 * ~/.android/adbkey.pub.
 */
const adbKeyRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  // GET /api/v1/user/adb-keys
  fastify.get('/', async (request, reply) => {
    const keys = await db
      .select({
        id: adbKeys.id,
        title: adbKeys.title,
        fingerprint: adbKeys.fingerprint,
        createdAt: adbKeys.createdAt,
      })
      .from(adbKeys)
      .where(eq(adbKeys.userId, request.user!.sub))
      .orderBy(adbKeys.createdAt);

    return reply.send({ keys });
  });

  // POST /api/v1/user/adb-keys
  fastify.post('/', async (request, reply) => {
    const { publicKey, title } = (request.body ?? {}) as {
      publicKey?: string;
      title?: string;
    };

    if (!publicKey) {
      return reply.status(400).send({ error: 'publicKey is required', code: 'public_key_required' });
    }

    let parsed;
    try {
      parsed = parseAdbPublicKey(publicKey);
    } catch (err) {
      if (err instanceof InvalidAdbKeyError) {
        return reply.status(400).send({ error: err.message, code: 'invalid_adb_key' });
      }
      throw err;
    }

    // The fingerprint is globally unique: the same key can't belong to two
    // people, since authorization decides identity precisely by the key.
    const [existing] = await db
      .select({ id: adbKeys.id, userId: adbKeys.userId })
      .from(adbKeys)
      .where(eq(adbKeys.fingerprint, parsed.fingerprint))
      .limit(1);

    if (existing) {
      return reply.status(409).send({
        error:
          existing.userId === request.user!.sub
            ? 'Ten klucz jest już dodany'
            : 'Ten klucz jest już zarejestrowany na innym koncie',
        code:
          existing.userId === request.user!.sub ? 'adb_key_already_added' : 'adb_key_taken',
        fingerprint: parsed.fingerprint,
      });
    }

    const [key] = await db
      .insert(adbKeys)
      .values({
        userId: request.user!.sub,
        title: title?.trim() || parsed.comment || null,
        fingerprint: parsed.fingerprint,
        publicKey: parsed.publicKey,
      })
      .returning({
        id: adbKeys.id,
        title: adbKeys.title,
        fingerprint: adbKeys.fingerprint,
        createdAt: adbKeys.createdAt,
      });

    await writeAuditLog({
      userId: request.user!.sub,
      userEmail: request.user!.email,
      action: 'adbkey.add',
      resourceType: 'adb_key',
      resourceId: parsed.fingerprint,
      ipAddress: getClientIp(request),
      userAgent: request.headers['user-agent'],
    });

    return reply.status(201).send({ key });
  });

  // DELETE /api/v1/user/adb-keys/:id
  fastify.delete<{ Params: { id: string } }>('/:id', async (request, reply) => {
    const [deleted] = await db
      .delete(adbKeys)
      .where(
        and(
          eq(adbKeys.id, request.params.id),
          eq(adbKeys.userId, request.user!.sub)
        )
      )
      .returning({ fingerprint: adbKeys.fingerprint });

    if (!deleted) {
      return reply.status(404).send({ error: 'Klucz nie znaleziony', code: 'adb_key_not_found' });
    }

    await writeAuditLog({
      userId: request.user!.sub,
      userEmail: request.user!.email,
      action: 'adbkey.remove',
      resourceType: 'adb_key',
      resourceId: deleted.fingerprint,
      ipAddress: getClientIp(request),
      userAgent: request.headers['user-agent'],
    });

    return reply.send({ message: 'Klucz usunięty' });
  });
};

export default adbKeyRoutes;
