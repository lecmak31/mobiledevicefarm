import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
import { buildDocsServer } from '../src/docs/openapi.js';
import type { FastifyInstance } from 'fastify';

/**
 * API documentation.
 *
 * Documentation that drifts from the code is worse than none: it looks like the
 * source of truth but misleads. These tests make sure the document describes
 * what the server actually exposes.
 */
describe('OpenAPI', () => {
  let app: FastifyInstance;
  let spec: any;

  beforeAll(async () => {
    app = await buildApp();
    await app.ready();
    spec = app.swagger();
  });

  afterAll(async () => {
    await app.close();
  });

  it('opisuje wszystkie zarejestrowane trasy', () => {
    const documented = Object.values(spec.paths).reduce(
      (n: number, ops: any) =>
        n + Object.keys(ops).filter((m) => m !== 'parameters').length,
      0
    );
    // The count grows with every new route; the threshold guards against the
    // document losing whole groups when plugin registration changes.
    expect(documented).toBeGreaterThanOrEqual(80);
  });

  it('grupuje operacje tagami zamiast zostawiać je bez przypisania', () => {
    const untagged = Object.entries(spec.paths).flatMap(([path, ops]: any) =>
      Object.entries(ops)
        .filter(([, s]: any) => !s.tags?.length)
        .map(([m]) => `${m} ${path}`)
    );
    expect(untagged).toEqual([]);
  });

  it('deklaruje uwierzytelnianie tokenem Bearer', () => {
    expect(spec.components.securitySchemes.bearerAuth).toMatchObject({
      type: 'http',
      scheme: 'bearer',
    });
  });

  it('nie zostawia ścieżek z końcowym ukośnikiem', () => {
    // A '/' route under the prefix yields '/api/v1/devices/', but everyone
    // calls it without the slash — the docs should show the form actually used.
    const trailing = Object.keys(spec.paths).filter(
      (p) => p.length > 1 && p.endsWith('/')
    );
    expect(trailing).toEqual([]);
  });

  it('opisuje pełną ścieżkę automatyzacji', () => {
    // This is why this documentation exists: without these operations the CI
    // tests can't run.
    const required = [
      ['post', '/api/v1/auth/login'],
      ['post', '/api/v1/user/tokens'],
      ['get', '/api/v1/devices'],
      ['post', '/api/v1/devices/{serial}/control'],
      ['delete', '/api/v1/devices/{serial}/control'],
      ['post', '/api/v1/devices/{serial}/remote-debug/enable'],
    ] as const;

    for (const [method, path] of required) {
      expect(spec.paths[path]?.[method]?.summary, `${method} ${path}`).toBeTruthy();
    }
  });

  it('wystawia sam dokument przy API', async () => {
    // On the API port only the document remains — it's consumed by the client
    // generator and the CI compatibility check.
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).paths['/api/v1/devices']).toBeTruthy();
  });

  it('serwuje interfejs dokumentacji na osobnym serwerze', async () => {
    const docs = await buildDocsServer(spec);
    await docs.ready();

    // Swagger UI redirects to /docs/static/index.html.
    const ui = await docs.inject({ method: 'GET', url: '/docs' });
    expect([200, 302]).toContain(ui.statusCode);

    // The port exists only for the docs, so the bare address should lead there.
    const root = await docs.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(302);
    expect(root.headers.location).toBe('/docs');

    await docs.close();
  });

  it('serwer dokumentacji podaje ten sam dokument co API', async () => {
    // Two diverging sets of descriptions are worse than one — hence passing the
    // ready-made document instead of registering the routes a second time.
    const docs = await buildDocsServer(spec);
    const res = await docs.inject({ method: 'GET', url: '/docs/json' });
    expect(Object.keys(JSON.parse(res.body).paths)).toEqual(Object.keys(spec.paths));
    await docs.close();
  });
});
