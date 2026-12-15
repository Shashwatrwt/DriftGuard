import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { IdempotencyConflictError, createDatabase } from '../../src/index.js';
import type { CreateRunInput, Database } from '../../src/index.js';
import { countRows, createTestDatabase, seedViaRepos } from '../harness/index.js';
import type { RepoSeed, TestDb } from '../harness/index.js';

/**
 * Spec §5 Q10 / D14 and CLAUDE.md ("retryable mutations accept idempotency keys"): sequential replay,
 * and genuinely concurrent createRun calls on separate pooled connections.
 */
let db: TestDb;
let database: Database;
let app: pg.Pool;
let S: RepoSeed;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 8 });
  app = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  S = await seedViaRepos(database, 'idem', { cases: 3 });
});
afterAll(async () => {
  await database.close();
  await app.end();
  await db.drop();
});

const input = (patch: Partial<CreateRunInput>): CreateRunInput => ({
  projectId: S.projectId,
  datasetId: S.datasetId,
  agentVersionId: S.agentVersionId,
  mode: 'live',
  repeats: 2,
  trigger: 'ci',
  engineVersion: 'engine-test-1',
  ...patch,
});
const run = (patch: Partial<CreateRunInput>) =>
  database.withTenant(S.orgId, (r) => r.runs.createRun(input(patch)));

const runsWithKey = async (key: string): Promise<number> =>
  (
    await database.withTenant(S.orgId, (r) => r.runs.list(S.projectId, { limit: 100 }))
  ).items.filter((x) => x.idempotencyKey === key).length;

describe('createRun idempotency, sequential', () => {
  it('same key and same request returns the existing run (created: false) and writes nothing more', async () => {
    const first = await run({ idempotencyKey: 'seq-1' });
    const attempts = await countRows(app, S.orgId, 'run_attempts');
    const second = await run({ idempotencyKey: 'seq-1' });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.run.id).toBe(first.run.id);
    expect(await countRows(app, S.orgId, 'run_attempts')).toBe(attempts);
    expect(await runsWithKey('seq-1')).toBe(1);
  });

  it('same key with a different request is an IdempotencyConflictError and writes nothing', async () => {
    await run({ idempotencyKey: 'seq-2', repeats: 2 });
    const attempts = await countRows(app, S.orgId, 'run_attempts');
    const err = await run({ idempotencyKey: 'seq-2', repeats: 3 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IdempotencyConflictError);
    expect(await countRows(app, S.orgId, 'run_attempts')).toBe(attempts);
  });

  it('case order in an explicit list does not make a replay a different request', async () => {
    const [a, b] = S.caseIds as [string, string];
    const first = await run({ idempotencyKey: 'seq-3', caseIds: [a, b] });
    const replay = await run({ idempotencyKey: 'seq-3', caseIds: [b, a] });
    expect(replay.created).toBe(false);
    expect(replay.run.id).toBe(first.run.id);
  });

  it('no key: every call creates a new run', async () => {
    const x = await run({});
    const y = await run({});
    expect(x.run.id).not.toBe(y.run.id);
  });
});

describe('createRun idempotency, concurrent (separate connections)', () => {
  it('N parallel calls with the same key and request yield exactly one run, one manifest, one created:true', async () => {
    for (let round = 0; round < 5; round++) {
      const key = `par-same-${String(round)}`;
      const attemptsBefore = await countRows(app, S.orgId, 'run_attempts');
      const results = await Promise.all(
        Array.from({ length: 6 }, () => run({ idempotencyKey: key })),
      );
      expect(results.filter((r) => r.created)).toHaveLength(1);
      expect(new Set(results.map((r) => r.run.id)).size).toBe(1);
      expect(await runsWithKey(key)).toBe(1);
      // 3 cases x 2 repeats, written once
      expect(await countRows(app, S.orgId, 'run_attempts')).toBe(attemptsBefore + 6);
    }
  });

  it('parallel calls with the same key but different requests: one wins, the others get IdempotencyConflictError', async () => {
    for (let round = 0; round < 5; round++) {
      const key = `par-diff-${String(round)}`;
      const settled = await Promise.allSettled(
        [2, 3, 4, 5].map((repeats) => run({ idempotencyKey: key, repeats })),
      );
      const ok = settled.filter((s) => s.status === 'fulfilled');
      const bad = settled.filter((s): s is PromiseRejectedResult => s.status === 'rejected');
      expect(ok, 'exactly one request wins').toHaveLength(1);
      expect(bad).toHaveLength(3);
      for (const b of bad) expect(b.reason).toBeInstanceOf(IdempotencyConflictError);
      expect(await runsWithKey(key)).toBe(1);
    }
  });
});
