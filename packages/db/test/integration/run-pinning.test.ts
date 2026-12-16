import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { EmptyManifestError, ValidationError, createDatabase } from '../../src/index.js';
import type { Case, CreateCaseRevisionInput, CreateRunInput, Database } from '../../src/index.js';
import {
  countRows,
  createTestDatabase,
  pgError,
  rawTenantTx,
  seedViaRepos,
} from '../harness/index.js';
import type { RepoSeed, TestDb } from '../harness/index.js';

/**
 * Spec §3.3 and §8.6: a run pins an immutable case set atomically; suite_hash is content-bound.
 * RP1 atomic, RP2 hash behaviour, RP3 immutability by privilege, plus ordering, engine_version and
 * the Q6 / explicit-list resolution rules. (RP4/RP5 need db:audit and RP6 needs Q5: later.)
 */
let db: TestDb;
let database: Database;
let app: pg.Pool;
let owner: pg.Pool;
let S: RepoSeed;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 4 });
  app = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  S = await seedViaRepos(database, 'pin', { cases: 3 });
});
afterAll(async () => {
  await database.close();
  await app.end();
  await owner.end();
  await db.drop();
});

const baseInput = (patch: Partial<CreateRunInput> = {}): CreateRunInput => ({
  projectId: S.projectId,
  datasetId: S.datasetId,
  agentVersionId: S.agentVersionId,
  mode: 'live',
  repeats: 2,
  trigger: 'manual',
  engineVersion: 'engine-test-1',
  ...patch,
});
const createRun = (patch: Partial<CreateRunInput> = {}) =>
  database.withTenant(S.orgId, (r) => r.runs.createRun(baseInput(patch)));

/** Independent recomputation (does NOT use @driftguard/core): sha256 of the sorted [case_id, content_hash] pairs. */
async function recomputeSuiteHash(runId: string): Promise<string> {
  const rows = await rawTenantTx(app, S.orgId, async (tx) => {
    const res = await tx.execute<{ case_id: string; content_hash: string }>(sql`
      SELECT DISTINCT ra.case_id, c.content_hash
      FROM run_attempts ra JOIN cases c ON c.org_id = ra.org_id AND c.id = ra.case_id
      WHERE ra.run_id = ${runId} ORDER BY ra.case_id`);
    return res.rows;
  });
  const pairs = rows.map((r) => [r.case_id, r.content_hash]);
  return createHash('sha256').update(JSON.stringify(pairs)).digest('hex');
}

const casesOf = (datasetId: string) =>
  database.withTenant(S.orgId, (r) => r.cases.listLatest(datasetId));

describe('createRun pins the manifest', () => {
  it('writes the run and cases x repeats attempts, planned_attempts, engine_version and a recomputable suite_hash', async () => {
    const { run, created } = await createRun({ repeats: 3, engineVersion: 'engine-pin-7' });
    expect(created).toBe(true);
    expect(run.status).toBe('queued');
    expect(run.engineVersion).toBe('engine-pin-7');
    expect(run.repeats).toBe(3);
    expect(run.plannedAttempts).toBe(9);
    const attempts = await database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id));
    expect(attempts).toHaveLength(9);
    expect(attempts.every((a) => a.status === 'queued' && a.tries === 0)).toBe(true);
    for (const caseId of S.caseIds) {
      expect(
        attempts
          .filter((a) => a.caseId === caseId)
          .map((a) => a.repeatIndex)
          .sort(),
      ).toEqual([0, 1, 2]);
    }
    expect(run.suiteHash).toBe(await recomputeSuiteHash(run.id));
  });

  it('repeat_index 0 is accepted by createRun: repeats = 1 yields exactly one attempt per case, at index 0', async () => {
    const { run } = await createRun({ repeats: 1 });
    const attempts = await database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id));
    expect(attempts).toHaveLength(S.caseIds.length);
    expect(attempts.map((a) => a.repeatIndex)).toEqual(attempts.map(() => 0));
  });

  it('suite_hash does not depend on the order of an explicit case list', async () => {
    const [c0, c1] = S.caseIds as [string, string];
    const x = await createRun({ caseIds: [c0, c1] });
    const y = await createRun({ caseIds: [c1, c0] });
    expect(x.run.suiteHash).toBe(y.run.suiteHash);
    expect(x.run.plannedAttempts).toBe(4);
  });

  it('default resolution = latest non-retired revision of every key (Q6); an explicit list may pin a retired one', async () => {
    const ds = await database.withTenant(S.orgId, (r) =>
      r.datasets.create({ projectId: S.projectId, name: 'q6' }),
    );
    const mk = (key: string, q: string) =>
      database.withTenant(S.orgId, (r) =>
        r.cases.createRevision({ datasetId: ds.id, key, input: { q } }),
      );
    const a1 = await mk('a', '1');
    const a2 = await mk('a', '2');
    const b1 = await mk('b', '1');
    expect(a2.case.revision).toBe(2);
    await database.withTenant(S.orgId, (r) => r.cases.retire(b1.case.id));
    const { run } = await createRun({ datasetId: ds.id });
    const attempts = await database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id));
    expect(new Set(attempts.map((a) => a.caseId))).toEqual(new Set([a2.case.id]));
    // explicit: a retired case can still be pinned (e.g. to reproduce an old run)
    const pinned = await createRun({ datasetId: ds.id, caseIds: [b1.case.id] });
    expect(pinned.run.plannedAttempts).toBe(2);
    // two revisions of one key in one manifest would double-count a logical case
    const err = await createRun({ datasetId: ds.id, caseIds: [a1.case.id, a2.case.id] }).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ValidationError);
  });

  it('rejects a dataset with no resolvable cases and writes nothing', async () => {
    const ds = await database.withTenant(S.orgId, (r) =>
      r.datasets.create({ projectId: S.projectId, name: 'empty' }),
    );
    const before = await countRows(app, S.orgId, 'runs');
    const err = await createRun({ datasetId: ds.id }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EmptyManifestError);
    expect(await countRows(app, S.orgId, 'runs')).toBe(before);
  });
});

describe('RP2: suite_hash is bound to case content, not to repeats or retirement', () => {
  it('is unchanged by repeats and by retiring a case after the run was created', async () => {
    const ds = await database.withTenant(S.orgId, (r) =>
      r.datasets.create({ projectId: S.projectId, name: 'rp2a' }),
    );
    for (const k of ['a', 'b']) {
      await database.withTenant(S.orgId, (r) =>
        r.cases.createRevision({ datasetId: ds.id, key: k, input: { k } }),
      );
    }
    const r2 = await createRun({ datasetId: ds.id, repeats: 2 });
    const r5 = await createRun({ datasetId: ds.id, repeats: 5 });
    expect(r2.run.suiteHash).toBe(r5.run.suiteHash);
    const [first] = await casesOf(ds.id);
    await database.withTenant(S.orgId, (r) => r.cases.retire(first?.id ?? ''));
    expect(await recomputeSuiteHash(r2.run.id)).toBe(r2.run.suiteHash);
  });

  it('changes when a case gets a new revision, flips gate_mode, or changes tags; identical content makes no new revision', async () => {
    const ds = await database.withTenant(S.orgId, (r) =>
      r.datasets.create({ projectId: S.projectId, name: 'rp2b' }),
    );
    const rev = (patch: Partial<CreateCaseRevisionInput>) =>
      database.withTenant(S.orgId, (r) =>
        r.cases.createRevision({ datasetId: ds.id, key: 'k', input: { q: 'same' }, ...patch }),
      );
    const other = await database.withTenant(S.orgId, (r) =>
      r.cases.createRevision({ datasetId: ds.id, key: 'other', input: { q: 'o' } }),
    );
    const v1 = await rev({});
    const h1 = (await createRun({ datasetId: ds.id })).run.suiteHash;

    const same = await rev({});
    expect(same.created).toBe(false);
    expect(same.case.id).toBe(v1.case.id);
    expect((await createRun({ datasetId: ds.id })).run.suiteHash).toBe(h1);

    const hashes = new Set([h1]);
    for (const patch of [
      { input: { q: 'changed' } },
      { gateMode: 'hard' as const },
      { tags: ['security'] },
    ]) {
      const r = await rev(patch);
      expect(r.created, JSON.stringify(patch)).toBe(true);
      const h = (await createRun({ datasetId: ds.id })).run.suiteHash;
      expect(hashes.has(h), `${JSON.stringify(patch)} must produce a new suite_hash`).toBe(false);
      hashes.add(h);
    }
    expect(other.case.revision).toBe(1);
  });
});

describe('RP3: immutability by privilege (app role)', () => {
  it.each([
    ['cases.input', 'UPDATE cases SET input = \'{"x":1}\'', '42501'],
    ['cases.content_hash', "UPDATE cases SET content_hash = 'tampered'", '42501'],
    ['agent_versions.config', 'UPDATE agent_versions SET config = \'{"x":1}\'', '42501'],
    ['run_attempts.case_id', 'UPDATE run_attempts SET case_id = case_id', '42501'],
    ['run_attempts.run_id', 'UPDATE run_attempts SET run_id = run_id', '42501'],
    ['runs.suite_hash', "UPDATE runs SET suite_hash = 'x'", '42501'],
    ['runs.planned_attempts', 'UPDATE runs SET planned_attempts = 1', '42501'],
    ['runs.engine_version', "UPDATE runs SET engine_version = 'x'", '42501'],
  ])('UPDATE %s is denied', async (_name, statement, code) => {
    const err = await pgError(() =>
      rawTenantTx(app, S.orgId, (tx) => tx.execute(sql.raw(statement))),
    );
    expect(err?.code).toBe(code);
  });

  it('UPDATE cases SET retired_at succeeds (the only updatable case column)', async () => {
    const ds = await database.withTenant(S.orgId, (r) =>
      r.datasets.create({ projectId: S.projectId, name: 'rp3' }),
    );
    const c = await database.withTenant(S.orgId, (r) =>
      r.cases.createRevision({ datasetId: ds.id, key: 'k', input: { q: 1 } }),
    );
    const retired: Case = await database.withTenant(S.orgId, (r) => r.cases.retire(c.case.id));
    expect(retired.retiredAt).toBeInstanceOf(Date);
    const err = await pgError(() =>
      rawTenantTx(app, S.orgId, (tx) =>
        tx.execute(sql`UPDATE cases SET retired_at = now() WHERE id = ${c.case.id}`),
      ),
    );
    expect(err).toBeNull();
  });
});

describe('RP1: createRun is atomic', () => {
  it('a fault after the run row and some attempts leaves no run and no attempts; without the fault it succeeds', async () => {
    const runsBefore = await countRows(app, S.orgId, 'runs');
    const attemptsBefore = await countRows(app, S.orgId, 'run_attempts');
    // Fault injection from outside the code under test: the owner installs a trigger that fails an attempt insert.
    await owner.query(`
      CREATE FUNCTION inject_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.repeat_index = 1 THEN RAISE EXCEPTION 'injected fault' USING ERRCODE = 'P0001'; END IF;
        RETURN NEW;
      END $$`);
    await owner.query(
      'CREATE TRIGGER inject_fault BEFORE INSERT ON run_attempts FOR EACH ROW EXECUTE FUNCTION inject_fault()',
    );
    try {
      const err = await pgError(() => createRun({ repeats: 2 }));
      expect(err?.code).toBe('P0001');
      expect(err?.message).toMatch(/injected fault/);
      expect(await countRows(app, S.orgId, 'runs')).toBe(runsBefore);
      expect(await countRows(app, S.orgId, 'run_attempts')).toBe(attemptsBefore);
    } finally {
      await owner.query('DROP TRIGGER inject_fault ON run_attempts');
      await owner.query('DROP FUNCTION inject_fault()');
    }
    const ok = await createRun({ repeats: 2 });
    expect(ok.created).toBe(true);
    expect(await countRows(app, S.orgId, 'runs')).toBe(runsBefore + 1);
  });
});
