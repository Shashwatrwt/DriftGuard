import { randomBytes } from 'node:crypto';

import { PostgreSqlContainer } from '@testcontainers/postgresql';
import type { TestProject } from 'vitest/node';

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
  const container = await new PostgreSqlContainer('postgres:17-alpine')
    .withUsername('postgres')
    .withPassword(harness.superPassword)
    .start();
  const full: PgHarness = { ...harness, host: container.getHost(), port: container.getPort() };

  await prepareCluster(full, { originMs });

  project.provide('pgHarness', full);
  return async () => {
    await container.stop();
  };
}
