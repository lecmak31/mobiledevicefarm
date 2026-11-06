import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readBuildInfo, type BuildInfo } from '@mdf/shared/build-info';

/**
 * This service's version. The logic lives in @mdf/shared, because the server and
 * provider must answer the same way — otherwise comparing their versions would be
 * meaningless.
 */
export const buildInfo: BuildInfo = readBuildInfo(
  path.dirname(fileURLToPath(import.meta.url))
);

export type { BuildInfo };
