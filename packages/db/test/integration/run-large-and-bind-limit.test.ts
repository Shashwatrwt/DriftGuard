import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDatabase } from '../../src/index.js';
import type { Database } from '../../src/index.js';
import { ATTEMPT_INSERT_COLUMNS, PG_MAX_BIND_PARAMS, attemptChunkRows } from '../../src/limits.js';
import { countRows, createTestDatabase, rawTenantTx, seedViaRepos } from '../harness/index.js';
import type { RepoSeed, TestDb } from '../harness/index.js';

/**
 * The attempt bulk-insert is chunked by the PostgreSQL bind-parameter limit. This file (1) pins the limit on
 * the real server and driver, and (2) creates a manifest of 25,000 attempts (> 20,000), which needs several chunks.
 */
let db: TestDb;
let database: Database;
let app: pg.Pool;
let S: RepoSeed;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 4 });
  app = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  S = await seedViaRepos(database, 'large', { cases: 100 });
}, 120_000);
afterAll(async () => {
  await database.close();
  await app.end();
  await db.drop();
});

// An ARRAY[...] constructor avoids the 1,664-column limit of a SELECT list; each element is one bind parameter.
const probe = (n: number) =>
  app.query(
    `SELECT cardinality(ARRAY[${Array.from({ length: n }, (_, i) => `$${String(i + 1)}::int`).join(', ')}])`,
    Array.from({ length: n }, () => 1),
  );

describe('PostgreSQL bind-parameter limit (characterisation on this server + driver)', () => {
  it('65,535 parameters work and 65,536 are rejected', async () => {
    expect((await probe(PG_MAX_BIND_PARAMS)).rows[0]).toEqual({ cardinality: PG_MAX_BIND_PARAMS });
    await expect(probe(PG_MAX_BIND_PARAMS + 1)).rejects.toThrow();
  });

  it('one chunk of attempt rows stays under half the limit', () => {
    expect(attemptChunkRows() * ATTEMPT_INSERT_COLUMNS).toBeLessThanOrEqual(PG_MAX_BIND_PARAMS / 2);
  });
});

describe('large manifest', () => {
  it('100 cases x 250 repeats = 25,000 attempts: all written, once, in one atomic createRun', async () => {
    const { run, created } = await database.withTenant(S.orgId, (r) =>
      r.runs.createRun({
        projectId: S.projectId,
        datasetId: S.datasetId,
        agentVersionId: S.agentVersionId,
        mode: 'replay',
        repeats: 250,
        trigger: 'schedule',
        engineVersion: 'engine-test-1',
      }),
    );
    expect(created).toBe(true);
    expect(run.plannedAttempts).toBe(25_000);
    expect(25_000 / attemptChunkRows()).toBeGreaterThan(2); // really spans several chunks
    const distinct = await rawTenantTx(app, S.orgId, async (tx) => {
      const res = await tx.execute<{ n: string }>(
        sql`SELECT count(DISTINCT (case_id, repeat_index))::text AS n FROM run_attempts WHERE run_id = ${run.id}`,
      );
      return Number(res.rows[0]?.n);
    });
    expect(distinct).toBe(25_000);
    expect(await countRows(app, S.orgId, 'run_attempts')).toBe(100 * 1 + 25_000);
  }, 120_000);
});
