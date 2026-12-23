import { z } from 'zod';
import { loadEnv } from '@mdf/shared/load-env';

loadEnv(import.meta.url);

const envSchema = z.object({
  PORT: z.coerce.number().default(28001),
  // No default: we derive it from PORT below, so shifting PORT alone doesn't
  // leave the docs on the old port.
  DOCS_PORT: z.coerce.number().optional(),
  HOST: z.string().default('0.0.0.0'),
  /**
   * TLS certificate and key. Without them the farm runs over http and only a
   * browser on the same machine will see the phone screen — browsers expose
   * WebCodecs only in a secure context. A certificate for an IP address is issued
   * by `ops/cert.sh`, see docs/en/https.md.
   */
  TLS_CERT: z.string().optional(),
  TLS_KEY: z.string().optional(),
  /**
   * Port of the page a new person downloads the certificate from. Runs over plain
   * http, because someone without the certificate can't open the farm over https —
   * and the certificate lives on the farm. Comes up only together with TLS.
   */
  CERT_PORT: z.coerce.number().default(28099),
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  DATABASE_URL: z
    .string()
    .default('postgresql://mdf:mdf_secret@localhost:5433/mobiledevicefarm'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  AUTH_SECRET: z
    .string()
    .default('change-me-in-production-use-a-long-random-string'),
  JWT_ACCESS_TOKEN_EXPIRY: z.string().default('15m'),
  JWT_REFRESH_TOKEN_EXPIRY: z.string().default('7d'),
  /**
   * Whether the refresh cookie has the `Secure` flag (https only). Defaults to
   * `false` — dev and localhost run over http. Behind TLS (directly or via a
   * proxy) set `true`, otherwise the browser will also send it over http.
   */
  COOKIE_SECURE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  CORS_ORIGIN: z.string().default('*'),
  SESSION_TIMEOUT_MINS: z.coerce.number().default(30),
  DEVICE_CLEANUP_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  BOOKING_MAX_HOURS: z.coerce.number().default(24),
  ADMIN_EMAIL: z.string().default('admin@mobiledevicefarm.local'),
  // No default: an empty password stops the seed with a readable error instead
  // of creating an admin account with a known password.
  ADMIN_PASSWORD: z.string().default(''),
  ADMIN_NAME: z.string().default('Admin'),
  PROVIDER_API_URL: z.string().default('http://localhost:28003'),
  ADB_HOST: z.string().default('127.0.0.1'),
  ADB_PORT: z.coerce.number().default(5037),
  /**
   * Email sending ("forgot password" reset). A typical internal relay with no
   * authentication and no TLS: `SMTP_HOST=smtp.example.internal`, `SMTP_PORT=25`,
   * `SMTP_USE_TLS=false`, `SMTP_FROM=MobileDeviceFarm_Reporter@example.com`, no
   * `SMTP_USER`/`SMTP_PASSWORD`. For a relay with authentication set both and
   * `SMTP_USE_TLS=true`. Email turns on when HOST and FROM are set; otherwise the
   * reset works via a code from the administrator (fallback).
   */
  SMTP_HOST: z.string().default(''),
  SMTP_PORT: z.coerce.number().default(25),
  SMTP_USER: z.string().default(''),
  SMTP_PASSWORD: z.string().default(''),
  SMTP_FROM: z.string().default(''),
  SMTP_USE_TLS: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('Invalid environment variables:', parsed.error.flatten());
  process.exit(1);
}

/**
 * In production we must not start with the default `AUTH_SECRET` — this secret
 * signs JWT tokens, so a known value means anyone can forge an admin token.
 * Better to refuse to start with a readable error than to come up with false
 * security.
 */
const PLACEHOLDER_AUTH_SECRET = 'change-me-in-production-use-a-long-random-string';
if (parsed.data.NODE_ENV === 'production' && parsed.data.AUTH_SECRET === PLACEHOLDER_AUTH_SECRET) {
  console.error(
    'AUTH_SECRET has its default value in production — set a long, random secret ' +
      '(e.g. `openssl rand -hex 32`) in the environment variables.'
  );
  process.exit(1);
}

/** The docs run one port above the API by default. */
export const env = {
  ...parsed.data,
  DOCS_PORT: parsed.data.DOCS_PORT ?? parsed.data.PORT + 1,
};
