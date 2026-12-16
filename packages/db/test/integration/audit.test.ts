import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { suiteHash } from '@driftguard/core';
import pg from 'pg';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AuditConfigError,
  RECOMPUTED_SUITE_HASH_SQL,
  inReadOnlyTransaction,
  runAudit,
} from '../../src/audit/audit.js';
import type { AuditViolation } from '../../src/audit/audit.js';
import { insertRawRun, newId, openWorld, pgError } from '../harness/index.js';
import type { World } from '../harness/index.js';

/**
 * db:audit (spec §3.3, §7, §8.5, §8.6): SP4 (the database accepts a mismatched run, the audit reports exactly
 * that row), SP5 (the harness guard, tested at the end), RP4, RP5, the suite-hash parity with core, the
 * read-only and BYPASSRLS safety checks and the CLI exit codes. Tamper tests use the OWNER role (spec §8.2).
 */
const worlds: World[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close();
});
async function world(options: { cases?: number; repeats?: number } = {}): Promise<World> {
  const w = await openWorld('aud', { cases: 3, repeats: 2, ...options });
  worlds.push(w);
  return w;
}

type Key = Pick<AuditViolation, 'rule' | 'table' | 'orgId' | 'id'>;
const keys = (vs: AuditViolation[]): Key[] =>
  vs
    .map(({ rule, table, orgId, id }) => ({ rule, table, orgId, id }))
    .sort((a, b) => `${a.rule}${a.id}`.localeCompare(`${b.rule}${b.id}`));
const audit = async (w: World): Promise<Key[]> => keys(await runAudit(w.db.ownerUrl));
const sortKeys = (ks: Key[]): Key[] => keys(ks);

/** A second project in the same org with its own dataset, cases, agent and version; plus a second dataset in P1. */
async function extraGraph(w: World) {
  const s = w.seed;
  return w.database.withTenant(s.orgId, async (r) => {
    const p2 = await r.projects.create({ slug: 'proj-2', name: 'Second' });
    const d2 = await r.datasets.create({ projectId: p2.id, name: 'dataset-2' });
    const d1b = await r.datasets.create({ projectId: s.projectId, name: 'dataset-1b' });
    const mk = async (datasetId: string, key: string) =>
      (await r.cases.createRevision({ datasetId, key, input: { q: key } })).case.id;
    const agent2 = await r.agents.create({ projectId: p2.id, name: 'agent-2' });
    const v2 = await r.agentVersions.getOrCreate({
      agentId: agent2.id,
      config: { prompt: 'p', model: 'm' },
    });
    return {
      p2: p2.id,
      d2: d2.id,
      d2Cases: [await mk(d2.id, 'x-0'), await mk(d2.id, 'x-1')],
      d1b: d1b.id,
      d1bCase: await mk(d1b.id, 'b-0'),
      versionP2: v2.version.id,
    };
  });
}

describe('safety of the audit itself', () => {
  it('refuses to run as a role that RLS applies to (it would see nothing and report a false "clean")', async () => {
    const w = await world();
    await expect(runAudit(w.db.appUrl)).rejects.toBeInstanceOf(AuditConfigError);
    await expect(runAudit(w.db.appUrl)).rejects.toThrow(/BYPASSRLS|superuser/i);
  });

  it('accepts a connected client as well as a URL', async () => {
    const w = await world();
    const client = new pg.Client({ connectionString: w.db.ownerUrl });
    await client.connect();
    try {
      expect(await runAudit(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  it('its transaction is READ ONLY: a write inside it fails with 25006, and the client stays usable', async () => {
    const w = await world();
    const client = new pg.Client({ connectionString: w.db.ownerUrl });
    await client.connect();
    try {
      const err = await pgError(() =>
        inReadOnlyTransaction(client, (c) =>
          c.query("INSERT INTO orgs (id, slug, name) VALUES ($1, 'x', 'x')", [newId()]),
        ),
      );
      expect(err?.code).toBe('25006');
      expect((await client.query('SELECT 1 AS one')).rows[0]).toEqual({ one: 1 });
    } finally {
      await client.end();
    }
  });
});

describe('SP5 basis: data produced by the repository is clean', () => {
  it('reports no violation for runs made by createRun (all rules)', async () => {
    const w = await world();
    await extraGraph(w);
    await w.database.withTenant(w.seed.orgId, (r) =>
      r.runs.createRun({
        projectId: w.seed.projectId,
        datasetId: w.seed.datasetId,
        agentVersionId: w.seed.agentVersionId,
        mode: 'live',
        repeats: 3,
        trigger: 'manual',
        engineVersion: 'e',
      }),
    );
    expect(await audit(w)).toEqual([]);
  });
});

describe('SP4: a privileged writer can create a mismatched run; the audit returns exactly that row', () => {
  it('R1: the run points at a dataset of another project', async () => {
    const w = await world();
    const x = await extraGraph(w);
    const { runId } = await insertRawRun(w.owner, {
      orgId: w.seed.orgId,
      projectId: w.seed.projectId,
      datasetId: x.d2,
      agentVersionId: w.seed.agentVersionId,
      caseIds: x.d2Cases,
      repeats: 1,
    });
    w.db.allowAuditViolations(
      'SP4: raw SQL as owner writes a run whose dataset is in another project',
    );
    expect(await audit(w)).toEqual([{ rule: 'R1', table: 'runs', orgId: w.seed.orgId, id: runId }]);
  });

  it('R2: the run points at an agent version of another project', async () => {
    const w = await world();
    const x = await extraGraph(w);
    const { runId } = await insertRawRun(w.owner, {
      orgId: w.seed.orgId,
      projectId: w.seed.projectId,
      datasetId: w.seed.datasetId,
      agentVersionId: x.versionP2,
      caseIds: w.seed.caseIds,
      repeats: 1,
    });
    w.db.allowAuditViolations(
      'SP4: raw SQL as owner writes a run whose agent is in another project',
    );
    expect(await audit(w)).toEqual([{ rule: 'R2', table: 'runs', orgId: w.seed.orgId, id: runId }]);
  });

  it("R3: an attempt's case belongs to another dataset of the run's project", async () => {
    const w = await world();
    const x = await extraGraph(w);
    const { runId, attemptIds } = await insertRawRun(w.owner, {
      orgId: w.seed.orgId,
      projectId: w.seed.projectId,
      datasetId: w.seed.datasetId,
      agentVersionId: w.seed.agentVersionId,
      caseIds: [w.seed.caseIds[0] ?? '', x.d1bCase],
      repeats: 1,
    });
    w.db.allowAuditViolations('SP4: raw SQL as owner pins a case from another dataset');
    const found = await audit(w);
    expect(found).toEqual([
      { rule: 'R3', table: 'run_attempts', orgId: w.seed.orgId, id: attemptIds[1] },
    ]);
    expect(runId).toBeDefined();
  });

  it('the database itself accepts all three (documents the known limit, ADR 0007)', async () => {
    const w = await world();
    const x = await extraGraph(w);
    await expect(
      insertRawRun(w.owner, {
        orgId: w.seed.orgId,
        projectId: w.seed.projectId,
        datasetId: x.d2,
        agentVersionId: w.seed.agentVersionId,
        caseIds: x.d2Cases,
        repeats: 1,
      }),
    ).resolves.toBeDefined();
    w.db.allowAuditViolations('SP4: documents that the database accepts a mismatched run');
  });
});

describe('RP5: the manifest is sealed', () => {
  it('the repository offers no way to add attempts to an existing run', async () => {
    const w = await world();
    const methods = await w.database.withTenant(w.seed.orgId, (r) =>
      Promise.resolve({ runs: Object.keys(r.runs), attempts: Object.keys(r.runAttempts) }),
    );
    for (const name of [...methods.runs, ...methods.attempts]) {
      expect(name, name).not.toMatch(/^(insert|add|append|push)/i);
    }
    expect(methods.runs.filter((n) => /create/i.test(n))).toEqual(['createRun']);
    expect(methods.attempts.filter((n) => /create/i.test(n))).toEqual([]);
  });

  it('P1: an extra attempt for an existing case makes count(run_attempts) differ from planned_attempts', async () => {
    const w = await world();
    await w.owner.query(
      `INSERT INTO run_attempts (org_id, id, run_id, case_id, repeat_index, status)
       VALUES ($1,$2,$3,$4,5,'queued')`,
      [w.seed.orgId, newId(), w.seed.runId, w.seed.caseIds[0]],
    );
    w.db.allowAuditViolations('RP5: direct insert into a sealed manifest');
    expect(await audit(w)).toEqual([
      { rule: 'P1', table: 'runs', orgId: w.seed.orgId, id: w.seed.runId },
    ]);
  });

  it('an attempt for a NEW case also breaks the shape rule and the suite hash', async () => {
    const w = await world();
    const extra = await w.database.withTenant(w.seed.orgId, (r) =>
      r.cases.createRevision({ datasetId: w.seed.datasetId, key: 'late', input: { q: 'late' } }),
    );
    await w.owner.query(
      `INSERT INTO run_attempts (org_id, id, run_id, case_id, repeat_index, status)
       VALUES ($1,$2,$3,$4,0,'queued')`,
      [w.seed.orgId, newId(), w.seed.runId, extra.case.id],
    );
    w.db.allowAuditViolations('RP5: direct insert of an attempt for a case outside the manifest');
    const found = await audit(w);
    expect(found.map((k) => k.rule)).toEqual(['P1', 'P2', 'P3']);
    expect(new Set(found.map((k) => k.id))).toEqual(new Set([w.seed.runId]));
  });

  it('P2: count(distinct case) x repeats differs from planned_attempts although the counts match', async () => {
    const w = await world(); // 3 cases x 2 repeats = 6 attempts
    await w.owner.query('UPDATE runs SET repeats = 4 WHERE org_id = $1 AND id = $2', [
      w.seed.orgId,
      w.seed.runId,
    ]);
    w.db.allowAuditViolations('RP5: repeats changed under a pinned manifest');
    expect(await audit(w)).toEqual([
      { rule: 'P2', table: 'runs', orgId: w.seed.orgId, id: w.seed.runId },
    ]);
  });
});

describe('RP4: tampering with a pinned case is reported', () => {
  it('variant 1: input changed, content_hash left alone -> P4 on that case only', async () => {
    const w = await world();
    const caseId = w.seed.caseIds[0] ?? '';
    await w.owner.query(
      `UPDATE cases SET input = '{"q":"tampered"}' WHERE org_id = $1 AND id = $2`,
      [w.seed.orgId, caseId],
    );
    w.db.allowAuditViolations('RP4: owner edits case input without updating content_hash');
    // The recomputed suite_hash still matches (it is built from the stored content_hash): only P4 sees this.
    expect(await audit(w)).toEqual([
      { rule: 'P4', table: 'cases', orgId: w.seed.orgId, id: caseId },
    ]);
  });

  it('variant 2: content_hash changed -> P4 on the case and P3 on every run that pins it', async () => {
    const w = await world();
    const second = await w.database.withTenant(w.seed.orgId, (r) =>
      r.runs.createRun({
        projectId: w.seed.projectId,
        datasetId: w.seed.datasetId,
        agentVersionId: w.seed.agentVersionId,
        mode: 'live',
        repeats: 1,
        trigger: 'manual',
        engineVersion: 'e',
      }),
    );
    const caseId = w.seed.caseIds[0] ?? '';
    await w.owner.query(
      `UPDATE cases SET content_hash = 'tampered' WHERE org_id = $1 AND id = $2`,
      [w.seed.orgId, caseId],
    );
    w.db.allowAuditViolations('RP4: owner edits content_hash');
    expect(await audit(w)).toEqual(
      sortKeys([
        { rule: 'P4', table: 'cases', orgId: w.seed.orgId, id: caseId },
        { rule: 'P3', table: 'runs', orgId: w.seed.orgId, id: w.seed.runId },
        { rule: 'P3', table: 'runs', orgId: w.seed.orgId, id: second.run.id },
      ]),
    );
  });

  it('a tampered case that no run pins is still found (P4 scans all cases)', async () => {
    const w = await world();
    const unpinned = await w.database.withTenant(w.seed.orgId, (r) =>
      r.cases.createRevision({ datasetId: w.seed.datasetId, key: 'unpinned', input: { q: 1 } }),
    );
    await w.owner.query(`UPDATE cases SET tags = ARRAY['x'] WHERE org_id = $1 AND id = $2`, [
      w.seed.orgId,
      unpinned.case.id,
    ]);
    w.db.allowAuditViolations('RP4: owner edits tags of an unpinned case');
    expect(await audit(w)).toEqual([
      { rule: 'P4', table: 'cases', orgId: w.seed.orgId, id: unpinned.case.id },
    ]);
  });
});

describe('suite_hash parity: the SQL recomputation equals core suiteHash()', () => {
  const recomputed = async (w: World): Promise<Map<string, string | null>> => {
    const { rows } = await w.owner.query<{ id: string; recomputed: string | null }>(
      RECOMPUTED_SUITE_HASH_SQL,
    );
    return new Map(rows.map((r) => [r.id, r.recomputed]));
  };

  it('matches core and the stored value for repository-made runs (repeats > 1, subsets, many cases)', async () => {
    const w = await world({ cases: 12, repeats: 3 });
    const s = w.seed;
    const runs = [
      (
        await w.database.withTenant(s.orgId, (r) =>
          r.runs.createRun({
            projectId: s.projectId,
            datasetId: s.datasetId,
            agentVersionId: s.agentVersionId,
            mode: 'live',
            repeats: 5,
            trigger: 'manual',
            engineVersion: 'e',
          }),
        )
      ).run,
      (
        await w.database.withTenant(s.orgId, (r) =>
          r.runs.createRun({
            projectId: s.projectId,
            datasetId: s.datasetId,
            agentVersionId: s.agentVersionId,
            mode: 'live',
            repeats: 2,
            trigger: 'manual',
            engineVersion: 'e',
            caseIds: s.caseIds.slice(3, 9).reverse(),
          }),
        )
      ).run,
    ];
    const sql = await recomputed(w);
    for (const run of runs) {
      const { rows } = await w.owner.query<{ case_id: string; content_hash: string }>(
        `SELECT DISTINCT ra.case_id, c.content_hash FROM run_attempts ra
         JOIN cases c ON c.org_id = ra.org_id AND c.id = ra.case_id WHERE ra.run_id = $1`,
        [run.id],
      );
      const core = suiteHash(rows.map((r) => ({ caseId: r.case_id, contentHash: r.content_hash })));
      expect(sql.get(run.id), `run ${run.id}`).toBe(core);
      expect(run.suiteHash).toBe(core);
    }
  });

  it('matches core when content_hash needs JSON escaping and ids sort in a mixed order', async () => {
    const w = await world();
    const s = w.seed;
    const weird = [
      'plain',
      'we"ird',
      'back\\slash',
      'tab\there',
      'néé',
      'emoji\u{1F600}',
      'ctl\u0001x',
    ];
    const caseIds = weird.map(() => randomUUID());
    for (const [i, hash] of weird.entries()) {
      await w.owner.query(
        `INSERT INTO cases (org_id, id, dataset_id, key, revision, input, content_hash)
         VALUES ($1,$2,$3,$4,1,'{}',$5)`,
        [s.orgId, caseIds[i], s.datasetId, `weird-${String(i)}`, hash],
      );
    }
    const { runId } = await insertRawRun(w.owner, {
      orgId: s.orgId,
      projectId: s.projectId,
      datasetId: s.datasetId,
      agentVersionId: s.agentVersionId,
      caseIds,
      repeats: 2,
    });
    const core = suiteHash(caseIds.map((caseId, i) => ({ caseId, contentHash: weird[i] ?? '' })));
    expect((await recomputed(w)).get(runId)).toBe(core);
    w.db.allowAuditViolations(
      'parity fixture: content_hash values are deliberately not real hashes (P4)',
    );
    const found = await audit(w);
    expect(found.every((k) => k.rule === 'P4')).toBe(true); // and no P3: the recomputation agrees with core
    expect(found).toHaveLength(weird.length);
  });
});

describe('SP5 guard (TestDb.drop runs db:audit after every file)', () => {
  it('allowAuditViolations needs a non-empty reason', async () => {
    const w = await world();
    expect(() => {
      w.db.allowAuditViolations('');
    }).toThrow(/reason/);
    expect(() => {
      w.db.allowAuditViolations('   ');
    }).toThrow(/reason/);
  });

  it('fails the file when a violation was left behind without being declared', async () => {
    const w = await openWorld('guard', { cases: 2, repeats: 1 });
    await w.owner.query(`UPDATE cases SET content_hash = 'x' WHERE org_id = $1`, [w.seed.orgId]);
    await expect(w.close()).rejects.toThrow(/SP5 guard: db:audit found/);
  });

  it('fails the file when violations were declared but there is nothing to allow', async () => {
    const w = await openWorld('guard', { cases: 2, repeats: 1 });
    w.db.allowAuditViolations('stale declaration');
    await expect(w.close()).rejects.toThrow(/nothing to allow/);
  });

  it('passes when declared violations exist', async () => {
    const w = await openWorld('guard', { cases: 2, repeats: 1 });
    await w.owner.query(`UPDATE cases SET content_hash = 'x' WHERE org_id = $1`, [w.seed.orgId]);
    w.db.allowAuditViolations('this test tampers on purpose');
    await expect(w.close()).resolves.toBeUndefined();
  });
});

describe('db:audit command', () => {
  const run = promisify(execFile);
  const pkgDir = fileURLToPath(new URL('../..', import.meta.url));
  const tsx = `${pkgDir}node_modules/.bin/tsx`;
  const cli = (env: Record<string, string>) =>
    run(tsx, ['src/audit/run.ts'], {
      cwd: pkgDir,
      env: { PATH: process.env.PATH ?? '', ...env },
    }).then(
      (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
      (e: unknown) => {
        const failure = e as { code: number; stdout: string; stderr: string };
        return { code: failure.code, out: failure.stdout, err: failure.stderr };
      },
    );

  it('exits 0 and says so on a clean database', async () => {
    const w = await world();
    const r = await cli({ DATABASE_MIGRATE_URL: w.db.ownerUrl });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/0 violations/);
  });

  it('exits 1 and lists rule, table and id (never row content) when violations exist', async () => {
    const w = await world();
    await w.owner.query(`UPDATE cases SET input = '{"secret":"do-not-print"}' WHERE org_id = $1`, [
      w.seed.orgId,
    ]);
    w.db.allowAuditViolations('CLI test tampers on purpose');
    const r = await cli({ DATABASE_MIGRATE_URL: w.db.ownerUrl });
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/P4\s+cases\s+/);
    expect(r.out).toContain(w.seed.caseIds[0] ?? 'missing');
    expect(r.out + r.err).not.toContain('do-not-print');
  });

  it('exits 2 without DATABASE_MIGRATE_URL, and 2 when the role cannot see all tenants', async () => {
    const w = await world();
    expect((await cli({})).code).toBe(2);
    const asApp = await cli({ DATABASE_MIGRATE_URL: w.db.appUrl });
    expect(asApp.code).toBe(2);
    expect(asApp.err).toMatch(/BYPASSRLS|superuser/i);
  });
});
