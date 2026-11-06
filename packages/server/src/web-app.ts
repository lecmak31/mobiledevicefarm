import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';

/**
 * Serving the built web UI.
 *
 * In development the UI is served by Vite on a separate port, which proxies
 * `/api` to the server. After a build there's a directory of files that NOBODY
 * served — the app built fine but couldn't run outside the dev machine.
 *
 * The server now serves it itself: one service, one port, no middleman. When the
 * directory is absent (working from sources) we simply register nothing — Vite
 * handles it on its own port anyway.
 */

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Paths that belong to the API — they must not fall through to the UI. */
const API_ROUTES = ['/api', '/healthz', '/readyz', '/metrics', '/ws', '/documentation'];

export function findWebAppDir(): string | null {
  const specified = process.env.WEB_DIST_PATH;
  if (specified) return existsSync(specified) ? specified : null;

  // The number of steps to the `web` package is the same from `src` and `dist`.
  const fallback = path.resolve(MODULE_DIR, '../../web/dist');
  return existsSync(path.join(fallback, 'index.html')) ? fallback : null;
}

export async function registerWebApp(fastify: FastifyInstance): Promise<boolean> {
  const dir = findWebAppDir();
  if (!dir) return false;

  // `wildcard: true` serves files DYNAMICALLY from disk per request. With
  // `false`, @fastify/static enumerates files ONCE at startup — after a UI
  // rebuild (new hash) the new asset had no route and GET returned index.html
  // (text/html) instead of JS → blank page and a MIME error. Dynamic serving
  // removes the need to restart the server after every web build.
  await fastify.register(fastifyStatic, { root: dir, wildcard: true });

  /**
   * UI routes are handled by the browser, not the server.
   *
   * Hitting `/devices/SERIAL/screen` directly or refreshing the page asks the
   * server for an address it doesn't know — without this the user gets a 404
   * instead of the app. We return `index.html` and let the browser router sort
   * out the rest.
   *
   * Unknown API routes stay at a JSON 404: an automation client should get an
   * error, not an HTML page with no answer in it.
   */
  fastify.setNotFoundHandler((request, reply) => {
    const path = request.url.split('?')[0];
    const doApi = API_ROUTES.some((p) => path === p || path.startsWith(`${p}/`));

    if (doApi || request.method !== 'GET') {
      return reply.status(404).send({
        error: 'Not Found',
        message: `Route ${request.method}:${path} not found`,
        statusCode: 404,
      });
    }

    return reply.sendFile('index.html');
  });

  fastify.log.info({ dir }, 'Serving web UI from directory');
  return true;
}
