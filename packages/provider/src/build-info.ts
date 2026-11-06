import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBuildInfo, type BuildInfo } from '@mdf/shared/build-info';

/** Provider version — rides in the heartbeat so the server can spot a version mismatch. */
export const buildInfo: BuildInfo = readBuildInfo(
  path.dirname(fileURLToPath(import.meta.url))
);

export type { BuildInfo };
