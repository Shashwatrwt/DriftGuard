import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NotFoundError, ProjectMismatchError, createDatabase } from '../../src/index.js';
import type { CreateRunInput, Database } from '../../src/index.js';
import { countRows, createTestDatabase, seedViaRepos } from '../harness/index.js';
import type { RepoSeed, TestDb } from '../harness/index.js';

/**
 * Spec §8.5 (OQ8, org-only tenancy): R1 run.project = dataset.project, R2 run.project = agent.project,
 * R3 every case belongs to the run's dataset. The database enforces org isolation only; the repository
 * enforces these on write. SP1-SP3 and SP7. (SP4-SP6 need db:audit: M1b-2.)
 */
let db: TestDb;
let database: Database;
let pool: pg.Pool;

/** Org X: two projects. P1 has dataset D1 (+ second dataset D1b) and agent; P2 has D2 and its own agent. */
interface World extends RepoSeed {
  p2: string;
  d1b: string;
  d1bCase: string;
  d2: string;
  d2Case: string;
  agentVersionP2: string;
}
let X: World;
let Y: RepoSeed;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 4 });
  pool = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  const base = await seedViaRepos(database, 'x', { cases: 2 });
  X = await database.withTenant(base.orgId, async (r) => {
    const p2 = await r.projects.create({ slug: 'proj-2', name: 'Second' });
    const d1b = await r.datasets.create({ projectId: base.projectId, name: 'dataset-b' });
    const d2 = await r.datasets.create({ projectId: p2.id, name: 'dataset-2' });
    const c1b = await r.cases.createRevision({ datasetId: d1b.id, key: 'b-0', input: { q: 'b' } });
    const c2 = await r.cases.createRevision({ datasetId: d2.id, key: 'x-0', input: { q: 'x' } });
    const agent2 = await r.agents.create({ projectId: p2.id, name: 'agent-2' });
    const v2 = await r.agentVersions.getOrCreate({
      agentId: agent2.id,
      config: { prompt: 'p', model: 'm' },
    });
    return {
      ...base,
      p2: p2.id,
      d1b: d1b.id,
      d1bCase: c1b.case.id,
      d2: d2.id,
      d2Case: c2.case.id,
      agentVersionP2: v2.version.id,
    };
  });
  Y = await seedViaRepos(database, 'y');
});
afterAll(async () => {
  await database.close();
  await pool.end();
  await db.drop();
});

const input = (patch: Partial<CreateRunInput>): CreateRunInput => ({
  projectId: X.projectId,
  datasetId: X.datasetId,
  agentVersionId: X.agentVersionId,
  mode: 'live',
  repeats: 2,
  trigger: 'manual',
  engineVersion: 'engine-test-1',
  ...patch,
});

describe('same-project rules (org-only tenancy, enforced by the repository)', () => {
  it('control: a consistent request succeeds', async () => {
    const { run } = await database.withTenant(X.orgId, (r) =>
      r.runs.createRun(input({ idempotencyKey: 'control' })),
    );
    expect(run.projectId).toBe(X.projectId);
  });

  it('SP1/R1: a dataset from another project (same org) is rejected and nothing is written', async () => {
    const before = [
      await countRows(pool, X.orgId, 'runs'),
      await countRows(pool, X.orgId, 'run_attempts'),
    ];
    const err = await database
      .withTenant(X.orgId, (r) => r.runs.createRun(input({ datasetId: X.d2 })))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectMismatchError);
    expect((err as ProjectMismatchError).rule).toBe('R1');
    expect([
      await countRows(pool, X.orgId, 'runs'),
      await countRows(pool, X.orgId, 'run_attempts'),
    ]).toEqual(before);
  });

  it('SP2/R2: an agent version from another project (same org) is rejected and nothing is written', async () => {
    const before = [
      await countRows(pool, X.orgId, 'runs'),
      await countRows(pool, X.orgId, 'run_attempts'),
    ];
    const err = await database
      .withTenant(X.orgId, (r) => r.runs.createRun(input({ agentVersionId: X.agentVersionP2 })))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProjectMismatchError);
    expect((err as ProjectMismatchError).rule).toBe('R2');
    expect([
      await countRows(pool, X.orgId, 'runs'),
      await countRows(pool, X.orgId, 'run_attempts'),
    ]).toEqual(before);
  });

  it.each([
    ['another dataset in the same project', () => X.d1bCase],
    ['a dataset in another project', () => X.d2Case],
  ])(
    'SP3/R3: an explicit case list containing a case from %s is rejected and nothing is written',
    async (_n, pick) => {
      const before = [
        await countRows(pool, X.orgId, 'runs'),
        await countRows(pool, X.orgId, 'run_attempts'),
      ];
      const err = await database
        .withTenant(X.orgId, (r) =>
          r.runs.createRun(input({ caseIds: [X.caseIds[0] ?? '', pick()] })),
        )
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProjectMismatchError);
      expect((err as ProjectMismatchError).rule).toBe('R3');
      expect([
        await countRows(pool, X.orgId, 'runs'),
        await countRows(pool, X.orgId, 'run_attempts'),
      ]).toEqual(before);
    },
  );

  it('an unknown case id is NotFound, not a mismatch', async () => {
    const err = await database
      .withTenant(X.orgId, (r) =>
        r.runs.createRun(input({ caseIds: ['00000000-0000-7000-8000-00000000dead'] })),
      )
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
  });

  it('SP7: other-org ids fail earlier, as NotFound (RLS/composite FK), never as a project mismatch', async () => {
    const before = [await countRows(pool, X.orgId, 'runs'), await countRows(pool, Y.orgId, 'runs')];
    for (const patch of [
      { projectId: Y.projectId },
      { datasetId: Y.datasetId },
      { agentVersionId: Y.agentVersionId },
      { caseIds: [Y.caseIds[0] ?? ''] },
    ]) {
      const err = await database
        .withTenant(X.orgId, (r) => r.runs.createRun(input(patch)))
        .catch((e: unknown) => e);
      expect(err, JSON.stringify(patch)).toBeInstanceOf(NotFoundError);
    }
    expect([
      await countRows(pool, X.orgId, 'runs'),
      await countRows(pool, Y.orgId, 'runs'),
    ]).toEqual(before);
  });
});
