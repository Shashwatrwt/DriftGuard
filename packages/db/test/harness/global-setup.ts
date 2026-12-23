import { randomBytes } from 'node:crypto';

import type { TestProject } from 'vitest/node';

import { startPostgres } from './postgres-container.js';
import { prepareCluster } from './prepare-cluster.js';
import type { PgHarness } from './types.js';

const secret = (): string => randomBytes(18).toString('hex');

/** One Postgres 17 container per run; the cluster preparation itself lives in prepare-cluster.ts. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const harness: Pick<
    PgHarness,
    'superPassword' | 'ownerPassword' | 'appPassword' | 'authPassword'
  > = {
    superPassword: secret(),
    ownerPassword: secret(),
    appPassword: secret(),
    authPassword: secret(),
  };

  const originMs = Date.now();
  // MITIGATION: retries only a startup timeout ("Port N not bound after Nms"); see start-retry.ts.
  const { value: container, attempts: startAttempts } = await startPostgres(harness.superPassword);
  const full: PgHarness = { ...harness, host: container.getHost(), port: container.getPort() };

  await prepareCluster(full, { originMs, startAttempts });

  project.provide('pgHarness', full);
  return async () => {
    await container.stop();
  };
}
