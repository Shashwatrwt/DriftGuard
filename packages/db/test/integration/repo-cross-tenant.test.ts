import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConflictError, NotFoundError, createDatabase } from '../../src/index.js';
import type { Database, TenantRepos } from '../../src/index.js';
import { createTestDatabase, newId, seedViaRepos } from '../harness/index.js';
import type { RepoSeed, TestDb } from '../harness/index.js';

/**
 * Spec §8.3 "Cross-tenant, repository": every exported repository method, called under org A with org B's
 * ids / slugs / idempotency key, never returns, updates or deletes B's rows. A meta-test fails if a method
 * has no probe, so a new method cannot ship untested. Also: every returned value is plain data (a repository
 * that leaked a raw handle or query builder would fail `expectPlainData`).
 */
let db: TestDb;
let database: Database;
let A: RepoSeed;
let B: RepoSeed;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 4 });
  A = await seedViaRepos(database, 'a');
  B = await seedViaRepos(database, 'b');
});
afterAll(async () => {
  await database.close();
  await db.drop();
});

/** Plain data = JSON-like values and Dates only: no functions, no class instances other than Date. */
function expectPlainData(value: unknown, path = 'result'): void {
  if (
    value === null ||
    ['string', 'number', 'boolean', 'bigint', 'undefined'].includes(typeof value)
  )
    return;
  expect(typeof value, `${path} must not be a function`).not.toBe('function');
  if (value instanceof Date) return;
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      expectPlainData(v, `${path}[${String(i)}]`);
    });
    return;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  expect(proto === Object.prototype || proto === null, `${path} must be a plain object`).toBe(true);
  for (const [k, v] of Object.entries(value as object)) expectPlainData(v, `${path}.${k}`);
}

type Outcome = { value: unknown } | { error: Error };
async function outcomeOf(fn: () => Promise<unknown>): Promise<Outcome> {
  try {
    return { value: await fn() };
  } catch (error) {
    return { error: error as Error };
  }
}

const orgIdsIn = (value: unknown): string[] => {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
      const o = v as Record<string, unknown>;
      if (typeof o.orgId === 'string') out.push(o.orgId);
      Object.values(o).forEach(walk);
    }
  };
  walk(value);
  return out;
};

interface Probe {
  call: (r: TenantRepos, other: RepoSeed) => Promise<unknown>;
  /** What org A must observe when it uses org B's identifiers. */
  expect: (o: Outcome) => void;
}
const returns = (check: (v: unknown) => void) => (o: Outcome) => {
  if ('error' in o) throw o.error;
  check(o.value);
};
const rejects = (type: new (...a: never[]) => Error) => (o: Outcome) => {
  expect('error' in o ? o.error : undefined, 'expected a rejection').toBeInstanceOf(type);
};
const isNull = returns((v) => {
  expect(v).toBeNull();
});
const isEmpty = returns((v) => {
  expect(v).toEqual([]);
});
const ownRowsOnly = returns((v) => {
  expect(new Set(orgIdsIn(v))).toEqual(new Set([A.orgId]));
});

const PROBES: Record<string, Probe[]> = {
  'orgs.create': [
    {
      // A's org row exists; B's slug is taken. Either way B's row is never touched.
      call: (r) => r.orgs.create({ slug: 'org-b', name: 'hijack' }),
      expect: rejects(ConflictError),
    },
  ],
  'orgs.get': [
    {
      call: (r) => r.orgs.get(),
      expect: returns((v) => {
        expect((v as { id: string }).id).toBe(A.orgId);
      }),
    },
  ],
  'projects.create': [
    {
      // Same slug as the project that exists in BOTH orgs: conflicts inside A only.
      call: (r) => r.projects.create({ slug: 'proj', name: 'dup' }),
      expect: rejects(ConflictError),
    },
  ],
  'projects.get': [{ call: (r, o) => r.projects.get(o.projectId), expect: isNull }],
  'projects.getBySlug': [{ call: (r) => r.projects.getBySlug('proj'), expect: ownRowsOnly }],
  'projects.list': [{ call: (r) => r.projects.list(), expect: ownRowsOnly }],
  'projects.update': [
    {
      call: (r, o) => r.projects.update(o.projectId, { name: 'hacked' }),
      expect: rejects(NotFoundError),
    },
  ],
  'datasets.create': [
    {
      call: (r, o) => r.datasets.create({ projectId: o.projectId, name: 'x' }),
      expect: rejects(NotFoundError),
    },
  ],
  'datasets.get': [{ call: (r, o) => r.datasets.get(o.datasetId), expect: isNull }],
  'datasets.list': [{ call: (r, o) => r.datasets.list(o.projectId), expect: isEmpty }],
  'datasets.update': [
    {
      call: (r, o) => r.datasets.update(o.datasetId, { name: 'hacked' }),
      expect: rejects(NotFoundError),
    },
  ],
  'cases.createRevision': [
    {
      call: (r, o) =>
        r.cases.createRevision({ datasetId: o.datasetId, key: 'case-0', input: { q: 'x' } }),
      expect: rejects(NotFoundError),
    },
  ],
  'cases.get': [{ call: (r, o) => r.cases.get(o.caseIds[0] ?? ''), expect: isNull }],
  'cases.listLatest': [{ call: (r, o) => r.cases.listLatest(o.datasetId), expect: isEmpty }],
  'cases.retire': [
    { call: (r, o) => r.cases.retire(o.caseIds[0] ?? ''), expect: rejects(NotFoundError) },
  ],
  'agents.create': [
    {
      call: (r, o) => r.agents.create({ projectId: o.projectId, name: 'x' }),
      expect: rejects(NotFoundError),
    },
  ],
  'agents.get': [{ call: (r, o) => r.agents.get(o.agentId), expect: isNull }],
  'agents.list': [{ call: (r, o) => r.agents.list(o.projectId), expect: isEmpty }],
  'agents.update': [
    {
      call: (r, o) => r.agents.update(o.agentId, { name: 'hacked' }),
      expect: rejects(NotFoundError),
    },
  ],
  'agentVersions.getOrCreate': [
    {
      call: (r, o) =>
        r.agentVersions.getOrCreate({
          agentId: o.agentId,
          config: { prompt: 'be helpful', model: 'model-1' },
        }),
      expect: rejects(NotFoundError),
    },
  ],
  'agentVersions.get': [{ call: (r, o) => r.agentVersions.get(o.agentVersionId), expect: isNull }],
  'agentVersions.list': [{ call: (r, o) => r.agentVersions.list(o.agentId), expect: isEmpty }],
  'runs.createRun': [
    {
      // SP7 flavour: B's project/dataset/agent version are invisible to A.
      call: (r, o) =>
        r.runs.createRun({
          projectId: o.projectId,
          datasetId: o.datasetId,
          agentVersionId: o.agentVersionId,
          mode: 'live',
          repeats: 1,
          trigger: 'manual',
          engineVersion: 'e',
        }),
      expect: rejects(NotFoundError),
    },
    {
      // B already used idempotency key 'same-key'; for A it is a brand-new key and yields A's own run.
      call: (r) =>
        r.runs.createRun({
          projectId: A.projectId,
          datasetId: A.datasetId,
          agentVersionId: A.agentVersionId,
          mode: 'live',
          repeats: 1,
          trigger: 'manual',
          engineVersion: 'engine-test-1',
          idempotencyKey: 'brand-new-key-for-a',
        }),
      expect: returns((v) => {
        expect((v as { created: boolean }).created).toBe(true);
        expect(new Set(orgIdsIn(v))).toEqual(new Set([A.orgId]));
      }),
    },
  ],
  'runs.get': [{ call: (r, o) => r.runs.get(o.runId), expect: isNull }],
  'runs.list': [
    {
      call: (r, o) => r.runs.list(o.projectId),
      expect: returns((v) => {
        expect((v as { items: unknown[] }).items).toEqual([]);
      }),
    },
  ],
  'runs.findReusableBaseline': [
    {
      call: (r, o) =>
        r.runs.findReusableBaseline({
          projectId: o.projectId,
          agentVersionId: o.agentVersionId,
          suiteHash: 'a'.repeat(64),
          mode: 'live',
          minRepeats: 1,
        }),
      expect: isNull,
    },
  ],
  'runs.listForPr': [
    { call: (r, o) => r.runs.listForPr(o.projectId, 7), expect: isEmpty },
    {
      // control: the same PR number in A's own project returns A's own run, and only that
      call: (r) => r.runs.listForPr(A.projectId, 7),
      expect: returns((v) => {
        expect((v as unknown[]).length).toBeGreaterThan(0);
        expect(new Set(orgIdsIn(v))).toEqual(new Set([A.orgId]));
      }),
    },
  ],
  'runs.checkCompatibility': [
    { call: (r, o) => r.runs.checkCompatibility(o.runId, o.runId), expect: rejects(NotFoundError) },
    { call: (r, o) => r.runs.checkCompatibility(A.runId, o.runId), expect: rejects(NotFoundError) },
    { call: (r, o) => r.runs.checkCompatibility(o.runId, A.runId), expect: rejects(NotFoundError) },
  ],
  'runs.transition': [
    { call: (r, o) => r.runs.transition(o.runId, 'running'), expect: rejects(NotFoundError) },
  ],
  'runAttempts.listByRun': [{ call: (r, o) => r.runAttempts.listByRun(o.runId), expect: isEmpty }],
  'runAttempts.progress': [
    {
      call: (r, o) => r.runAttempts.progress(o.runId),
      expect: returns((v) => {
        expect((v as { total: number }).total).toBe(0);
      }),
    },
  ],
  'runAttempts.listErrored': [
    { call: (r, o) => r.runAttempts.listErrored(o.runId), expect: isEmpty },
  ],
  'runAttempts.historyForCase': [
    { call: (r, o) => r.runAttempts.historyForCase(o.caseIds[0] ?? ''), expect: isEmpty },
  ],
  'scores.perCase': [
    { call: (r, o) => r.scores.perCase(o.runId, 'exact_match'), expect: isEmpty },
    {
      // control: A's own run has one ok exact_match result
      call: (r) => r.scores.perCase(A.runId, 'exact_match'),
      expect: returns((v) => {
        expect((v as unknown[]).length).toBe(1);
      }),
    },
  ],
  'scores.paired': [
    {
      call: (r, o) => r.scores.paired(o.runId, o.runId, 'exact_match'),
      expect: returns((v) => {
        expect((v as { items: unknown[] }).items).toEqual([]);
      }),
    },
    {
      // A's run against B's: B contributes nothing, so no case can be paired
      call: (r, o) => r.scores.paired(A.runId, o.runId, 'exact_match'),
      expect: returns((v) => {
        expect((v as { nPaired: number; nCandidateOnly: number }).nPaired).toBe(0);
        expect((v as { nCandidateOnly: number }).nCandidateOnly).toBe(0);
      }),
    },
  ],
  'scores.hardGateFindings': [
    { call: (r, o) => r.scores.hardGateFindings(o.runId), expect: isEmpty },
  ],
  'results.insert': [
    {
      call: (r, o) =>
        r.results.insert({ attemptId: o.attemptId, checkName: 'extra', status: 'ok', score: 1 }),
      expect: rejects(NotFoundError),
    },
  ],
  'results.listByAttempt': [
    { call: (r, o) => r.results.listByAttempt(o.attemptId), expect: isEmpty },
  ],
};

/** Everything of org B that a leak or a cross-tenant write could change, read as B. */
async function snapshot(seed: RepoSeed): Promise<unknown> {
  return database.withTenant(seed.orgId, async (r) => ({
    org: await r.orgs.get(),
    projects: await r.projects.list({ includeArchived: true }),
    datasets: await r.datasets.list(seed.projectId),
    cases: await r.cases.listLatest(seed.datasetId),
    agents: await r.agents.list(seed.projectId),
    versions: await r.agentVersions.list(seed.agentId),
    runs: await r.runs.list(seed.projectId),
    attempts: await r.runAttempts.listByRun(seed.runId),
    progress: await r.runAttempts.progress(seed.runId),
    scores: await r.scores.perCase(seed.runId, 'exact_match'),
    forPr: await r.runs.listForPr(seed.projectId, 7),
    results: await r.results.listByAttempt(seed.attemptId),
  }));
}

describe('probe registry is complete (a new repository method must get a probe)', () => {
  it('has exactly one-or-more probes for every method of every repository, and none for removed methods', async () => {
    const methods = await database.withTenant(A.orgId, (r) =>
      Promise.resolve(
        Object.entries(r).flatMap(([repo, impl]) =>
          Object.keys(impl as object).map((m) => `${repo}.${m}`),
        ),
      ),
    );
    expect(Object.keys(PROBES).sort()).toEqual(methods.sort());
  });
});

describe('org A using org B ids, slugs and idempotency key', () => {
  const entries = Object.entries(PROBES).flatMap(([name, probes]) =>
    probes.map((p, i) => [`${name}${probes.length > 1 ? ` #${String(i + 1)}` : ''}`, p] as const),
  );

  it.each(entries)('%s: never reaches B, returns plain data', async (_name, probe) => {
    const before = await snapshot(B);
    const outcome = await outcomeOf(() => database.withTenant(A.orgId, (r) => probe.call(r, B)));
    if ('value' in outcome) expectPlainData(outcome.value);
    probe.expect(outcome);
    expect(await snapshot(B), 'org B data must be unchanged').toEqual(before);
  });

  it('with an unknown tenant, every read is empty (fail closed)', async () => {
    const ghost = newId();
    await database.withTenant(ghost, async (r) => {
      expect(await r.orgs.get()).toBeNull();
      expect(await r.projects.list()).toEqual([]);
      expect(await r.projects.get(A.projectId)).toBeNull();
      expect(await r.runs.get(A.runId)).toBeNull();
    });
  });
});
