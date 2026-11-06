import { buildApp } from './app.js';
import { startCertHelper } from './cert-helper.js';
import { env } from './config/env.js';
import { closeDatabase } from './db/client.js';
import { closeRedis } from './messaging/redis.js';
import { seedAdminUser } from './db/seed.js';
import { seedCommonPool } from './db/seed-common-pool.js';
import { buildDocsServer } from './docs/openapi.js';

async function main() {
  const app = await buildApp();
  await seedAdminUser();
  // The common pool must exist before anyone sees the list: without it,
  // visibility starts from zero and the farm looks empty.
  await seedCommonPool();
  await app.ready();

  // The document is built from the API routes, so the docs server gets it ready-made.
  const docs = await buildDocsServer(app.swagger());

  const shutdown = async (signal: string) => {
    app.log.info(`Received ${signal}, shutting down...`);
    await docs.close();
    await app.close();
    await closeDatabase();
    await closeRedis();
    process.exit(0);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  try {
    await app.listen({ port: env.PORT, host: env.HOST });
    // Scheme from the config, not hard-coded: a line saying "http" when the farm
    // runs over https is worse than none — the browser gets nothing at that address.
    const scheme = env.TLS_CERT && env.TLS_KEY ? 'https' : 'http';
    app.log.info(
      `MobileDeviceFarm API server running at ${scheme}://${env.HOST}:${env.PORT}`
    );

    // The certificate page — only when the farm runs over https, since only then
    // is there anything to hand out. A failure of this page must not take down the
    // API, just like a failure of the docs.
    if (env.TLS_CERT && env.TLS_KEY) {
      try {
        startCertHelper({
          port: env.CERT_PORT,
          portApi: env.PORT,
          certPath: env.TLS_CERT,
          log: app.log,
        });
      } catch (err) {
        app.log.error({ err }, 'Failed to start the certificate page');
      }
    }

    // A docs failure must not take down the API — it's a separate, auxiliary service.
    try {
      await docs.listen({ port: env.DOCS_PORT, host: env.HOST });
      app.log.info(
        `API docs: http://${env.HOST}:${env.DOCS_PORT}/docs`
      );
    } catch (err) {
      app.log.error({ err, port: env.DOCS_PORT }, 'Failed to start the docs');
    }
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

main();
