import type { FastifyPluginAsync } from 'fastify';
import { authenticate } from '../middleware/auth.js';
import { requirePermission } from '../middleware/rbac.js';
import { providerBaseFor } from '../messaging/device-subscriber.js';
import {
  listArtifacts,
  findArtifactForUser,
} from '../services/artifact.service.js';

/**
 * Session artifacts.
 *
 * The file sits on the provider, so the server fetches and forwards it. The
 * client doesn't need to know which machine the device is on, or have network
 * access to it — and the download goes through a permission check the provider
 * wouldn't do on its own.
 */
const artifactRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook('preHandler', authenticate);

  const canSeeAll = (role: string) => role === 'admin' || role === 'super-admin';

  // GET /api/v1/artifacts
  fastify.get(
    '/',
    {
      preHandler: requirePermission('device:view'),
      schema: {
        summary: 'Session artifacts',
        description:
          'Logs collected during a session. A regular user sees only ' +
          'artifacts from their own sessions.',
      },
    },
    async (request, reply) => {
      const artifacts = await listArtifacts(
        request.user!.sub,
        canSeeAll(request.user!.role)
      );
      return reply.send({ artifacts });
    }
  );

  // GET /api/v1/artifacts/:id/download
  fastify.get<{ Params: { id: string } }>(
    '/:id/download',
    {
      preHandler: requirePermission('device:view'),
      schema: {
        summary: 'Download artifact',
        description: 'Returns the compressed log (gzip).',
      },
    },
    async (request, reply) => {
      const artifact = await findArtifactForUser(
        request.params.id,
        request.user!.sub,
        canSeeAll(request.user!.role)
      );

      if (!artifact) {
        return reply.status(404).send({ error: 'Artefakt nie znaleziony', code: 'artifact_not_found' });
      }

      // Each artifact kind sits on the provider under a different route and
      // downloads with a different file name. One place, so adding a kind is one
      // line, not a branch scattered across the whole download.
      const sources: Record<
        string,
        { path: string; file: string; contentType: string }
      > = {
        logcat: {
          path: `/artifacts/logcat/${artifact.sessionId}`,
          file: `logcat-${artifact.serial}-${artifact.sessionId}.log.gz`,
          contentType: 'application/gzip',
        },
        // The action log goes uncompressed (NDJSON) — see the provider route: a
        // gzipped `.gz` confused browsers and ended in "can't decompress".
        actions: {
          path: `/artifacts/actions/${artifact.sessionId}`,
          file: `actions-${artifact.serial}-${artifact.sessionId}.jsonl`,
          contentType: 'application/x-ndjson; charset=utf-8',
        },
        // Crashes (crash/ANR) — uncompressed NDJSON, like the action log.
        crash: {
          path: `/artifacts/crash/${artifact.sessionId}`,
          file: `crash-${artifact.serial}-${artifact.sessionId}.jsonl`,
          contentType: 'application/x-ndjson; charset=utf-8',
        },
      };
      const source = sources[artifact.kind];
      if (!source) {
        return reply.status(404).send({ error: 'Nieznany rodzaj artefaktu', code: 'unknown_artifact_kind' });
      }

      // The file sits on the device's provider (iOS/Android); providerBaseFor
      // routes to the right one, returning env.PROVIDER_API_URL for Android — backward compatible.
      const res = await fetch(`${providerBaseFor(artifact.serial)}${source.path}`, {
        signal: AbortSignal.timeout(30_000),
      }).catch(() => null);

      if (!res || !res.ok) {
        // The DB entry outlives the file when the provider was reinstalled or
        // its own retention kicked in. We say so outright instead of handing
        // back an empty file.
        return reply.status(410).send({
          error: 'Plik artefaktu nie jest już dostępny na providerze',
          code: 'artifact_file_gone',
        });
      }

      return reply
        .header('Content-Type', source.contentType)
        .header('Content-Disposition', `attachment; filename="${source.file}"`)
        .send(Buffer.from(await res.arrayBuffer()));
    }
  );
};

export default artifactRoutes;
