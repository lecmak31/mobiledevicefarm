import fs from 'node:fs/promises';
import path from 'node:path';
import { buildApp } from '../app.js';

/**
 * Writes the OpenAPI spec to a file.
 *
 * A document in the repo gives three things that `/docs` alone doesn't: it shows
 * up in code review, it can be versioned alongside the code, and contract tests
 * (e.g. Specmatic) can run against it without starting the server.
 */
const OUT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../../openapi.json'
);

const app = await buildApp();
await app.ready();
await fs.writeFile(OUT, JSON.stringify(app.swagger(), null, 2) + '\n');
await app.close();

console.log(`Wrote spec: ${OUT}`);
process.exit(0);
