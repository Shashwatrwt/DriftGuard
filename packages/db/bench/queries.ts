import pg from 'pg';

import type { TenantRepos } from '../src/repo/types.js';
import { must } from './must.js';
import { CHECK_NAMES } from './tiers.js';

/** One repository call to time. `org` is the tenant it runs as. */
export interface Call {
  org: string;
  run: (r: TenantRepos) => Promise<unknown>;
}

export type QueryId =
  'Q1' | 'Q2' | 'Q3' | 'Q4' | 'Q4t' | 'Q5' | 'Q6' | 'Q7' | 'Q9' | 'Q13' | 'Q14' | 'RA';

/** Fixed budgets (spec §9.2), p95 in ms, tier M, largest org, warm. Not to be edited here. */
export const BUDGETS_MS: Readonly<Partial<Record<QueryId, number>>> = {
  Q2: 50,
  Q1: 100,
  Q4: 300,
  Q4t: 300,
  Q5: 300,
};

/** Queries whose plan depends on an index over results(org_id, attempt_id). */
export const RESULTS_INDEX_SENSITIVE: readonly QueryId[] = ['Q4', 'Q4t', 'Q5', 'Q14', 'RA'];

export interface PlanExpect {
  /** At least one of these index names must appear in the plan of the large org. */
  anyIndex: string[];
  /** No Seq Scan on any of these relations in the plan of the large org. */
  noSeqScan: string[];
}

interface RunRow {
  id: string;
  datasetId: string;
  agentVersionId: string;
  suiteHash: string;
  mode: 'live' | 'replay';
  repeats: number;
  status: string;
  prNumber: number | null;
  createdText: string;
}

/** Parameter pool of one org, read once with the owner role before any timing (reads never affect the data). */
export interface OrgPool {
  orgId: string;
  projectId: string;
  mainDatasetId: string;
  /** Completed runs of the main (big) dataset, and their suite hashes. */
  bigRuns: RunRow[];
  /** Every completed run of the project (big and tiny). */
  completedRuns: RunRow[];
  /** Valid Q1 cursors at random depths of the project's run list, newest first. */
  cursors: string[];
  runListLength: number;
  prNumbers: number[];
  caseIds: string[];
  attemptIds: string[];
  checks: string[];
  /** Big-run suite hashes in use: more than one means cross-suite Q5 pairs exist. */
  suites: string[];
}

export async function loadPool(
  ownerUrl: string,
  orgId: string,
  rngInt: (n: number) => number,
  checks: number,
): Promise<OrgPool> {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const project = (
      await client.query<{ id: string }>('SELECT id FROM projects WHERE org_id = $1 LIMIT 1', [
        orgId,
      ])
    ).rows[0];
    if (project === undefined) throw new Error(`no project for org ${orgId}`);
    // Main dataset = the one with the most planned attempts per run (the tiny dataset has 1).
    const main = (
      await client.query<{ dataset_id: string }>(
        'SELECT dataset_id FROM runs WHERE org_id = $1 GROUP BY dataset_id ORDER BY max(planned_attempts) DESC LIMIT 1',
        [orgId],
      )
    ).rows[0];
    if (main === undefined) throw new Error(`no runs for org ${orgId}`);
    const runs = (
      await client.query<{
        id: string;
        dataset_id: string;
        agent_version_id: string;
        suite_hash: string;
        mode: 'live' | 'replay';
        repeats: number;
        status: string;
        pr_number: number | null;
        created_text: string;
      }>(
        `SELECT id, dataset_id, agent_version_id, suite_hash, mode, repeats, status, pr_number, created_at::text AS created_text
         FROM runs WHERE org_id = $1 AND project_id = $2 ORDER BY created_at DESC, id DESC`,
        [orgId, project.id],
      )
    ).rows.map((r): RunRow => ({
      id: r.id,
      datasetId: r.dataset_id,
      agentVersionId: r.agent_version_id,
      suiteHash: r.suite_hash,
      mode: r.mode,
      repeats: r.repeats,
      status: r.status,
      prNumber: r.pr_number,
      createdText: r.created_text,
    }));
    const completedRuns = runs.filter((r) => r.status === 'completed');
    const bigRuns = completedRuns.filter((r) => r.datasetId === main.dataset_id);
    const cursors: string[] = [];
    for (let i = 0; i < 1000 && runs.length > 60; i++) {
      const at = must(runs[rngInt(runs.length - 60)], 'run for a cursor');
      cursors.push(Buffer.from(JSON.stringify([at.createdText, at.id])).toString('base64url'));
    }
    const caseIds = (
      await client.query<{ id: string }>(
        'SELECT id FROM cases WHERE org_id = $1 AND dataset_id = $2 ORDER BY id LIMIT 2000',
        [orgId, main.dataset_id],
      )
    ).rows.map((r) => r.id);
    const sampleRun = bigRuns[0];
    const attemptIds =
      sampleRun === undefined
        ? []
        : (
            await client.query<{ id: string }>(
              'SELECT id FROM run_attempts WHERE org_id = $1 AND run_id = $2 ORDER BY id LIMIT 2000',
              [orgId, sampleRun.id],
            )
          ).rows.map((r) => r.id);
    return {
      orgId,
      projectId: project.id,
      mainDatasetId: main.dataset_id,
      bigRuns,
      completedRuns,
      cursors,
      runListLength: runs.length,
      prNumbers: [...new Set(runs.flatMap((r) => (r.prNumber === null ? [] : [r.prNumber])))],
      caseIds,
      attemptIds,
      checks: CHECK_NAMES.slice(0, checks),
      suites: [...new Set(bigRuns.map((r) => r.suiteHash))],
    };
  } finally {
    await client.end();
  }
}

export interface QueryDef {
  id: QueryId;
  label: string;
  plan: (resultsIndex: boolean) => PlanExpect;
  make: (p: OrgPool, rng: () => number) => Call;
}

const pick = <T>(xs: readonly T[], rng: () => number): T => {
  if (xs.length === 0) throw new Error('empty parameter pool');
  return xs[Math.floor(rng() * xs.length)] as T;
};

/** Two distinct big runs: half the time of the same suite, half the time of different suites (Q5 pairs). */
function pickPair(p: OrgPool, rng: () => number): [string, string] {
  const a = pick(p.bigRuns, rng);
  const wantSame = rng() < 0.5;
  const candidates = p.bigRuns.filter(
    (r) => r.id !== a.id && (wantSame ? r.suiteHash === a.suiteHash : r.suiteHash !== a.suiteHash),
  );
  const b =
    candidates.length > 0
      ? pick(candidates, rng)
      : pick(
          p.bigRuns.filter((r) => r.id !== a.id),
          rng,
        );
  return [a.id, b.id];
}

const resultsPlan = (resultsIndex: boolean): PlanExpect =>
  resultsIndex
    ? { anyIndex: ['results_attempt_idx'], noSeqScan: ['results', 'run_attempts'] }
    : { anyIndex: [], noSeqScan: [] };

export const QUERIES: readonly QueryDef[] = [
  {
    id: 'Q1',
    label: 'runs.list (page of 50; first page or random-depth cursor)',
    plan: () => ({ anyIndex: ['runs_list_idx'], noSeqScan: ['runs'] }),
    make: (p, rng) => {
      const cursor = rng() < 0.5 || p.cursors.length === 0 ? undefined : pick(p.cursors, rng);
      return {
        org: p.orgId,
        run: (r) => r.runs.list(p.projectId, cursor === undefined ? {} : { cursor }),
      };
    },
  },
  {
    id: 'Q2',
    label: 'runs.findReusableBaseline',
    plan: () => ({ anyIndex: ['runs_baseline_idx'], noSeqScan: ['runs'] }),
    make: (p, rng) => {
      const run = pick(p.completedRuns, rng);
      return {
        org: p.orgId,
        run: (r) =>
          r.runs.findReusableBaseline({
            projectId: p.projectId,
            agentVersionId: run.agentVersionId,
            suiteHash: run.suiteHash,
            mode: run.mode,
            minRepeats: run.repeats,
          }),
      };
    },
  },
  {
    id: 'Q3',
    label: 'runAttempts.progress',
    plan: () => ({ anyIndex: ['run_attempts_run_status_idx'], noSeqScan: ['run_attempts'] }),
    make: (p, rng) => {
      const run = pick(p.bigRuns, rng);
      return { org: p.orgId, run: (r) => r.runAttempts.progress(run.id) };
    },
  },
  {
    id: 'Q4',
    label: 'scores.perCase (one run, one check)',
    plan: resultsPlan,
    make: (p, rng) => {
      const run = pick(p.bigRuns, rng);
      const check = pick(p.checks, rng);
      return { org: p.orgId, run: (r) => r.scores.perCase(run.id, check) };
    },
  },
  {
    id: 'Q4t',
    label: "scores.perCase with tag 'security'",
    plan: resultsPlan,
    make: (p, rng) => {
      const run = pick(p.bigRuns, rng);
      const check = pick(p.checks, rng);
      return { org: p.orgId, run: (r) => r.scores.perCase(run.id, check, { tag: 'security' }) };
    },
  },
  {
    id: 'Q5',
    label: 'scores.paired (same-suite and cross-suite pairs)',
    plan: resultsPlan,
    make: (p, rng) => {
      const [a, b] = pickPair(p, rng);
      const check = pick(p.checks, rng);
      return { org: p.orgId, run: (r) => r.scores.paired(a, b, check) };
    },
  },
  {
    id: 'Q6',
    label: 'cases.listLatest (DISTINCT ON)',
    plan: () => ({ anyIndex: [], noSeqScan: [] }),
    make: (p) => ({ org: p.orgId, run: (r) => r.cases.listLatest(p.mainDatasetId) }),
  },
  {
    id: 'Q7',
    label: 'runAttempts.listErrored',
    plan: () => ({ anyIndex: ['run_attempts_run_status_idx'], noSeqScan: ['run_attempts'] }),
    make: (p, rng) => {
      const run = pick(p.bigRuns, rng);
      return { org: p.orgId, run: (r) => r.runAttempts.listErrored(run.id) };
    },
  },
  {
    id: 'Q9',
    label: 'runs.listForPr',
    plan: () => ({ anyIndex: ['runs_pr_idx'], noSeqScan: ['runs'] }),
    make: (p, rng) => {
      const pr = pick(p.prNumbers, rng);
      return { org: p.orgId, run: (r) => r.runs.listForPr(p.projectId, pr) };
    },
  },
  {
    id: 'Q13',
    label: 'runAttempts.historyForCase (provisional)',
    plan: () => ({ anyIndex: ['run_attempts_case_run_idx'], noSeqScan: ['run_attempts'] }),
    make: (p, rng) => {
      const id = pick(p.caseIds, rng);
      return { org: p.orgId, run: (r) => r.runAttempts.historyForCase(id) };
    },
  },
  {
    id: 'Q14',
    label: 'scores.hardGateFindings',
    plan: resultsPlan,
    make: (p, rng) => {
      const run = pick(p.bigRuns, rng);
      return { org: p.orgId, run: (r) => r.scores.hardGateFindings(run.id) };
    },
  },
  {
    id: 'RA',
    label: 'results.listByAttempt',
    plan: resultsPlan,
    make: (p, rng) => {
      const id = pick(p.attemptIds, rng);
      return { org: p.orgId, run: (r) => r.results.listByAttempt(id) };
    },
  },
];

export const byId = (id: QueryId): QueryDef => {
  const q = QUERIES.find((x) => x.id === id);
  if (q === undefined) throw new Error(`unknown query ${id}`);
  return q;
};
