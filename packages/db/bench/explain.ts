import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { buildRepos } from '../src/repo/build-repos.js';
import type { Call, PlanExpect, QueryDef } from './queries.js';

/**
 * Plan capture. Drizzle's node-postgres driver takes a `logger`, and a transaction inherits it, so the SQL a
 * repository method sends can be captured without touching the driver. `createDatabase` cannot expose the
 * option without widening its public type, so this module replicates the three-step transaction wrapper of
 * `withTenant` (begin, set_config, callback) around the REAL repository methods (`buildRepos`). It is used
 * for EXPLAIN only: every timing goes through the real `createDatabase().withTenant`.
 */
export interface Captured {
  sql: string;
  params: unknown[];
}

export interface Capture {
  statements: Captured[];
  /** Protocol-level named prepared statements seen in the session after the call (0 = unnamed, planned per call). */
  namedStatements: number;
}

const isWrapper = (text: string): boolean =>
  /^\s*(begin|commit|rollback)\b/i.test(text) || /set_config\(/i.test(text);

export async function captureStatements(appUrl: string, call: Call): Promise<Capture> {
  const pool = new pg.Pool({ connectionString: appUrl, max: 1 });
  const all: Captured[] = [];
  const db = drizzle(pool, {
    logger: { logQuery: (text, params) => void all.push({ sql: text, params }) },
  });
  let named = -1;
  try {
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('app.org_id', ${call.org}, true)`);
      await call.run(buildRepos(tx, call.org));
      const res = await tx.execute<{ n: string }>(
        sql`SELECT count(*)::text AS n FROM pg_prepared_statements`,
      );
      named = Number(res.rows[0]?.n);
    });
  } finally {
    await pool.end();
  }
  const statements = all.filter(
    (s) => !isWrapper(s.sql) && !s.sql.includes('pg_prepared_statements'),
  );
  if (statements.length === 0) throw new Error('capture saw no repository statement');
  return { statements, namedStatements: named };
}

export interface PlanNode {
  'Node Type': string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Plan Rows'?: number;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  Plans?: PlanNode[];
}

export function walk(node: PlanNode, visit: (n: PlanNode) => void): void {
  visit(node);
  for (const child of node.Plans ?? []) walk(child, visit);
}

export interface Explained {
  text: string;
  json: PlanNode;
  executionMs: number;
}

/** EXPLAIN (ANALYZE, BUFFERS, SETTINGS) for one captured statement, as the app role, rolled back. */
export async function explainStatement(
  appUrl: string,
  orgId: string,
  stmt: Captured,
  /** Planner settings applied with SET LOCAL inside the rolled-back transaction (diagnostics only). */
  localSettings: readonly 'enable_seqscan = off'[] = [],
): Promise<Explained> {
  const client = new pg.Client({ connectionString: appUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    for (const s of localSettings) await client.query(`SET LOCAL ${s}`);
    const textRes = await client.query<{ 'QUERY PLAN': string }>({
      text: `EXPLAIN (ANALYZE, BUFFERS, SETTINGS) ${stmt.sql}`,
      values: stmt.params,
    });
    const jsonRes = await client.query<{
      'QUERY PLAN': { Plan: PlanNode; 'Execution Time': number }[];
    }>({
      text: `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${stmt.sql}`,
      values: stmt.params,
    });
    await client.query('ROLLBACK');
    const top = jsonRes.rows[0]?.['QUERY PLAN'][0];
    if (top === undefined) throw new Error('EXPLAIN returned no plan');
    return {
      text: textRes.rows.map((r) => r['QUERY PLAN']).join('\n'),
      json: top.Plan,
      executionMs: top['Execution Time'],
    };
  } finally {
    await client.end();
  }
}

export interface Finding {
  kind: 'index' | 'no-seq-scan' | 'estimate';
  /** 'estimate' findings are recorded and reported but do not change the exit code. */
  fatal: boolean;
  message: string;
}

/** Plan assertions of one query on the large org (spec §9.3 falsifiers). */
export function assertPlan(id: string, plans: PlanNode[], expect: PlanExpect): Finding[] {
  const findings: Finding[] = [];
  const indexes = new Set<string>();
  const seqScans = new Set<string>();
  for (const plan of plans) {
    walk(plan, (n) => {
      if (n['Index Name'] !== undefined) indexes.add(n['Index Name']);
      if (n['Node Type'].includes('Seq Scan') && n['Relation Name'] !== undefined)
        seqScans.add(n['Relation Name']);
      const est = n['Plan Rows'];
      const act = (n['Actual Rows'] ?? 0) * (n['Actual Loops'] ?? 1);
      if (est !== undefined && act >= 100 && (est * 10 < act || act * 10 < est)) {
        findings.push({
          kind: 'estimate',
          fatal: false,
          message: `${id}: ${n['Node Type']}${n['Relation Name'] === undefined ? '' : ` on ${n['Relation Name']}`} estimated ${String(est)} rows, actual ${String(act)} (more than 10x apart)`,
        });
      }
    });
  }
  if (expect.anyIndex.length > 0 && !expect.anyIndex.some((i) => indexes.has(i))) {
    findings.push({
      kind: 'index',
      fatal: true,
      message: `${id}: expected one of [${expect.anyIndex.join(', ')}] in the plan, found [${[...indexes].join(', ') || 'no index'}]`,
    });
  }
  for (const rel of expect.noSeqScan) {
    if (seqScans.has(rel)) {
      findings.push({
        kind: 'no-seq-scan',
        fatal: true,
        message: `${id}: unexpected Seq Scan on ${rel} (hypothesis: none)`,
      });
    }
  }
  return findings;
}

export interface QueryPlanReport {
  id: string;
  org: string;
  namedStatements: number;
  statements: number;
  text: string;
  plans: PlanNode[];
}

export async function explainQuery(
  appUrl: string,
  def: QueryDef,
  call: Call,
  localSettings: readonly 'enable_seqscan = off'[] = [],
): Promise<QueryPlanReport> {
  const cap = await captureStatements(appUrl, call);
  const texts: string[] = [];
  const plans: PlanNode[] = [];
  for (const [i, stmt] of cap.statements.entries()) {
    const ex = await explainStatement(appUrl, call.org, stmt, localSettings);
    texts.push(
      `-- statement ${String(i + 1)} of ${String(cap.statements.length)} (execution ${ex.executionMs.toFixed(2)} ms)\n${stmt.sql}\n-- params: ${JSON.stringify(stmt.params)}\n${ex.text}`,
    );
    plans.push(ex.json);
  }
  return {
    id: def.id,
    org: call.org,
    namedStatements: cap.namedStatements,
    statements: cap.statements.length,
    text: texts.join('\n\n'),
    plans,
  };
}
