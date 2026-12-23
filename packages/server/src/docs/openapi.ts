import Fastify, { type FastifyInstance } from 'fastify';
import swagger, { type StaticDocumentSpec } from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';

/**
 * API documentation.
 *
 * Eighty-odd endpoints with no description are, for a developer integrating,
 * the difference between an hour and a day. The @fastify/swagger packages had
 * long been in the dependencies but weren't registered anywhere.
 *
 * The Swagger UI runs on a separate port (PORT + 1 by default), and on the API
 * only the document itself remains, at `/docs/json`. The document is useful on
 * the API port — consumed by the client generator and the CI compatibility
 * check — while the browser UI needn't be exposed where the API is.
 *
 * Tags are assigned AUTOMATICALLY from the path prefix, rather than added by
 * hand to 83 routes. Hand-written descriptions go only where they genuinely
 * help — on the automation path, since that's the reason this documentation
 * exists.
 */

/** Path prefix → group in the docs. Order matters: first match wins. */
const TAG_BY_PREFIX: [prefix: string, tag: string][] = [
  ['/api/v1/auth', 'Authentication'],
  ['/api/v1/user/tokens', 'API tokens'],
  ['/api/v1/user/adb-keys', 'ADB keys'],
  ['/api/v1/devices', 'Devices'],
  ['/api/v1/bookings', 'Bookings'],
  ['/api/v1/teams', 'Teams'],
  ['/api/v1/pools', 'Device pools'],
  ['/api/v1/users', 'Users'],
  ['/api/v1/analytics', 'Analytics'],
  ['/api/v1/events', 'Events'],
];

function tagFor(url: string): string {
  for (const [prefix, tag] of TAG_BY_PREFIX) {
    if (url.startsWith(prefix)) return tag;
  }
  return 'Service status';
}

const DESCRIPTION = `
Mobile device farm — API for controlling phones and booking them.

## Authentication

Two equivalent ways, both via the \`Authorization: Bearer <token>\` header:

- **session token** — from \`POST /api/v1/auth/login\`, short-lived, for the UI
- **API token** — from \`POST /api/v1/user/tokens\`, for scripts and CI

An API token has its owner's permissions, with one exception: it can't manage
tokens. A stolen secret can't bootstrap itself persistent access this way.

## Typical flow: remote debugging / CI

1. \`GET /api/v1/devices\` — find a free device (\`status: "online"\`, empty
   \`usedBy\` and \`bookedBy\`)
2. \`POST /api/v1/devices/{serial}/control\` — take it over
3. \`POST /api/v1/devices/{serial}/remote-debug/enable\` — returns an
   \`adb connect\` command; requires a key registered beforehand from
   \`~/.android/adbkey.pub\` via \`POST /api/v1/user/adb-keys\`
4. work remotely against \`adb connect <host>:<port>\`: \`adb\` from the console,
   **attach a debugger from Android Studio/IntelliJ** (JDWP), optionally tests
   (Appium/Maestro)
5. \`DELETE /api/v1/devices/{serial}/control\` — release it

Do step 5 on error too. A device left un-returned blocks others until the idle
timeout (\`SESSION_TIMEOUT_MINS\`); an open \`adb\` connection counts as work (a
debug session paused on a breakpoint won't be killed).

**Note on the bridge:** it carries install/shell/logcat/forward/**JDWP**, but
**NOT \`adb reverse\`**, and requires direct L4 access to the provider on the
port from the command (a reverse TLS proxy doesn't carry raw adb). Details and
gotchas: \`docs/en/android-remote-debug.md\`.

## Response codes worth handling

- \`409\` with \`code: "booked"\` — the device is booked by someone else
- \`412\` with \`code: "no_adb_keys"\` — no registered ADB key
- \`403\` with \`code: "password_change_required"\` — the account is awaiting a password change
`.trim();

export async function registerOpenApi(fastify: FastifyInstance): Promise<void> {
  await fastify.register(swagger, {
    openapi: {
      info: {
        title: 'MobileDeviceFarm API',
        description: DESCRIPTION,
        version: '0.1.0',
      },
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            description:
              'Session token from /auth/login or API token from /user/tokens.',
          },
        },
      },
      security: [{ bearerAuth: [] }],
    },
    transform: ({ schema, url }) => {
      // A route registered as '/' under the prefix shows up in the docs as
      // '/api/v1/devices/', but everyone calls it without the trailing slash.
      // The docs should show the form people actually use.
      const cleanUrl = url.length > 1 ? url.replace(/\/$/, '') : url;
      // Routes have no schemas of their own, so we attach the tag here — this
      // keeps the docs grouped without adding anything to eighty-odd route
      // definitions.
      const withTag = {
        ...(schema ?? {}),
        tags: schema?.tags ?? [tagFor(cleanUrl)],
      };
      return { schema: withTag, url: cleanUrl };
    },
  });

  // The document alone, no UI: that's enough for tooling, and the Swagger page
  // has its own port.
  fastify.get(
    '/docs/json',
    { schema: { summary: 'OpenAPI document', tags: ['Service status'] } },
    async () => fastify.swagger()
  );
}

/**
 * A separate server with the Swagger UI.
 *
 * We take the ready-made document from the API instance — otherwise we'd need a
 * second set of routes just so the plugin had something to describe, and those
 * two sets would diverge on the first change.
 */
export type OpenApiDocument = Extract<ReturnType<FastifyInstance['swagger']>, object>;

export async function buildDocsServer(
  document: OpenApiDocument
): Promise<FastifyInstance> {
  const docs = Fastify({ logger: false });

  await docs.register(swagger, {
    mode: 'static',
    // `swagger()`'s type also declares a 3.1 variant that the plugin's static
    // mode doesn't list; the document is the same object, so we cast once here
    // rather than burden every call with it.
    specification: { document: document as StaticDocumentSpec['document'] },
  });

  await docs.register(swaggerUi, {
    routePrefix: '/docs',
    uiConfig: { docExpansion: 'list', deepLinking: true },
  });

  // The port exists only for the docs, so hitting the bare address should lead
  // there rather than to a 404.
  docs.get('/', (_req, reply) => reply.redirect('/docs'));

  return docs;
}
