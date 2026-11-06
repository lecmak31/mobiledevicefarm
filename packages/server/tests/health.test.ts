import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
import type { FastifyInstance } from 'fastify';

// Mock database and redis checks
vi.mock('../src/db/client.js', () => ({
  checkDatabase: vi.fn().mockResolvedValue(true),
  closeDatabase: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../src/messaging/redis.js', () => ({
  checkRedis: vi.fn().mockResolvedValue(true),
  getRedis: vi.fn(),
  closeRedis: vi.fn().mockResolvedValue(undefined),
}));

describe('Health Routes', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /healthz returns ok when all checks pass', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/healthz',
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.status).toBe('ok');
    // Shape, not an exact number: the version grows with every release, and a
    // test pinned to it would fail every time and train people to fix it
    // without reading.
    expect(body.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(body.commit, 'brak informacji, co jest uruchomione').toBeTruthy();
    expect(body.checks.database).toBe('ok');
    expect(body.checks.redis).toBe('ok');
    expect(body.uptime).toBeTypeOf('number');
  });

  it('GET /readyz returns ready', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/readyz',
    });

    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body);
    expect(body.status).toBe('ready');
  });

  it('GET /metrics returns Prometheus metrics', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/metrics',
    });

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('mdf_http_requests_total');
    expect(response.body).toContain('mdf_http_request_duration_seconds');

    // Exposition format and default metrics — these change most easily when the
    // client library is swapped, and a Prometheus scrape stays silent about the
    // error and simply stops collecting data.
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.body).toMatch(/^# HELP /m);
    expect(response.body).toMatch(/^# TYPE mdf_http_requests_total counter$/m);
    expect(response.body).toContain('process_cpu_user_seconds_total');
    expect(response.body).toContain('nodejs_eventloop_lag_seconds');
  });
});
