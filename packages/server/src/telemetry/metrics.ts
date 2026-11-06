import { Registry, collectDefaultMetrics, Counter, Histogram, Gauge } from '@prometheus-io/client';

export const registry = new Registry();

collectDefaultMetrics({ register: registry });

export const httpRequestsTotal = new Counter({
  name: 'mdf_http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [registry],
});

export const httpRequestDuration = new Histogram({
  name: 'mdf_http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const devicesOnline = new Gauge({
  name: 'mdf_devices_online',
  help: 'Number of devices currently online',
  registers: [registry],
});

export const activeSessionsGauge = new Gauge({
  name: 'mdf_active_sessions',
  help: 'Number of active device sessions',
  registers: [registry],
});
