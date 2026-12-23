import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';

/**
 * Serving the built UI and the version in `/healthz`.
 *
 * The app would build but wouldn't run outside the dev machine: Vite served the
 * UI files, and in the finished artifact nobody served them. On top of that
 * `/healthz` returned a hard-coded version, so it said the same thing
 * regardless of what was actually running — exactly what tripped us up with a
 * server running half a day on stale code.
 *
 * We substitute a temporary UI directory: the test should check the server's
 * behavior, not whether someone ran the build beforehand.
 */
describe('UI served by the server', () => {
  let app: FastifyInstance;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'mdf-web-'));
    mkdirSync(path.join(dir, 'assets'), { recursive: true });
    writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>MDF</title>');
    writeFileSync(path.join(dir, 'assets', 'index.js'), 'console.log(1)');

    process.env.WEB_DIST_PATH = dir;
    const { buildApp } = await import('../src/app.js');
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
    delete process.env.WEB_DIST_PATH;
    rmSync(dir, { recursive: true, force: true });
  });

  it('serves the home page', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('MDF');
  });

  it('serves static files', async () => {
    const res = await app.inject({ method: 'GET', url: '/assets/index.js' });

    expect(res.statusCode).toBe(200);
  });

  it('an internal app URL returns index.html, not 404', async () => {
    // Hitting `/devices/SER1/screen` directly or refreshing the page asks the
    // server for a path it doesn't know. Without this, a separate preview
    // window would open on an error message.
    const res = await app.inject({ method: 'GET', url: '/devices/SER1/screen' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('MDF');
  });

  it('an unknown API route stays a JSON 404', async () => {
    // An automated client should get an error, not an HTML page in which it
    // will find no answer.
    const res = await app.inject({ method: 'GET', url: '/api/v1/czegos-takiego-nie-ma' });

    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('json');
  });

  it('a nonexistent POST request does not get the page', async () => {
    const res = await app.inject({ method: 'POST', url: '/cokolwiek' });

    expect(res.statusCode).toBe(404);
    expect(res.headers['content-type']).toContain('json');
  });
});

describe('Version in /healthz', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const { buildApp } = await import('../src/app.js');
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('returns the version and commit hash', async () => {
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    const body = JSON.parse(res.body);

    expect(body.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(body.commit, 'brak informacji, co jest uruchomione').toBeTruthy();
    expect(body).toHaveProperty('builtAt');
  });
});
