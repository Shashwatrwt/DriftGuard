import { caseContentHash } from '@driftguard/core';
import type { CaseCheck, GateMode, JsonValue } from '@driftguard/core';
import pg from 'pg';

/**
 * `db:audit` (spec §3.3, §7, §8.5): read-only detection of what the database cannot prevent by itself.
 *
 * - R1-R3: the same-project rules (org-only tenancy, ADR 0007).
 * - P1-P4: the run-pinning invariants (sealed manifest; content-bound suite and case hashes).
 * - A1: every organisation that has memberships has at least one ACTIVE owner (M2c-2). The repository prevents the
 *   state; nothing in the database does (no trigger), so this is the detective backstop for writers that bypass it.
 *
 * It must see every tenant, so it needs a role that bypasses row-level security; it refuses to run as any
 * other role (see `assertSeesAllTenants`). It is NOT exported from the package index: an application must never
 * hold the owner role (spec §6, §11). ADR 0010 records the design.
 */
export type AuditRuleId = 'R1' | 'R2' | 'R3' | 'P1' | 'P2' | 'P3' | 'P4' | 'A1';

export interface AuditRule {
  id: AuditRuleId;
  table: 'runs' | 'run_attempts' | 'cases' | 'orgs';
  description: string;
  /**
   * A read-only query returning `org_id`, `id` (and optionally `detail`) per violating row. P4 is computed in
   * TypeScript because canonical JSON is not reproducible in SQL (jsonb orders keys differently and adds
   * whitespace), so its `sql` is null.
   */
  sql: string | null;
}

export interface AuditViolation {
  rule: AuditRuleId;
  table: AuditRule['table'];
  orgId: string;
  id: string;
  /** Ids and counts only, never row content. */
  detail?: string;
}

/** The audit cannot give a trustworthy answer in this configuration (for example, the wrong role). */
export class AuditConfigError extends Error {}

/**
 * Recomputes `runs.suite_hash` from `run_attempts JOIN cases` exactly as `suiteHash()` in core builds it:
 * SHA-256 (hex) of the UTF-8 compact JSON `[["<case_id>","<content_hash>"],...]` over the DISTINCT cases of
 * the manifest, ordered by case id in byte order. `to_json(text)` escapes like `JSON.stringify`. A run with no
 * attempts has no recomputation (NULL), which differs from any stored hash. Shared by rule P3 and the parity
 * test against core. Returns `org_id, id, stored, recomputed` per run.
 */
export const RECOMPUTED_SUITE_HASH_SQL = `
SELECT r.org_id, r.id, r.suite_hash AS stored, s.recomputed
FROM runs r
LEFT JOIN LATERAL (
  SELECT encode(sha256(convert_to(
    '[' || string_agg(
      '[' || to_json(x.case_id::text)::text || ',' || to_json(x.content_hash)::text || ']',
      ',' ORDER BY x.case_id::text COLLATE "C") || ']',
    'UTF8')), 'hex') AS recomputed
  FROM (
    SELECT DISTINCT ra.case_id, c.content_hash
    FROM run_attempts ra
    JOIN cases c ON c.org_id = ra.org_id AND c.id = ra.case_id
    WHERE ra.org_id = r.org_id AND ra.run_id = r.id
  ) x
) s ON true`;

const MANIFEST_COUNTS = `
WITH m AS (
  SELECT org_id, run_id, count(*) AS attempts, count(DISTINCT case_id) AS cases
  FROM run_attempts GROUP BY org_id, run_id
)`;

export const AUDIT_RULES: readonly AuditRule[] = [
  {
    id: 'R1',
    table: 'runs',
    description:
      "R1: a run's dataset must belong to the run's project (runs.project_id = datasets.project_id).",
    sql: `
SELECT r.org_id, r.id, 'run project ' || r.project_id || ', dataset project ' || d.project_id AS detail
FROM runs r JOIN datasets d ON d.org_id = r.org_id AND d.id = r.dataset_id
WHERE d.project_id <> r.project_id`,
  },
  {
    id: 'R2',
    table: 'runs',
    description:
      "R2: a run's agent version must belong to an agent of the run's project (runs.project_id = agents.project_id).",
    sql: `
SELECT r.org_id, r.id, 'run project ' || r.project_id || ', agent project ' || a.project_id AS detail
FROM runs r
JOIN agent_versions av ON av.org_id = r.org_id AND av.id = r.agent_version_id
JOIN agents a ON a.org_id = av.org_id AND a.id = av.agent_id
WHERE a.project_id <> r.project_id`,
  },
  {
    id: 'R3',
    table: 'run_attempts',
    description: "R3: every attempt's case must belong to the run's dataset.",
    sql: `
SELECT ra.org_id, ra.id, 'case dataset ' || c.dataset_id || ', run dataset ' || r.dataset_id AS detail
FROM run_attempts ra
JOIN runs r ON r.org_id = ra.org_id AND r.id = ra.run_id
JOIN cases c ON c.org_id = ra.org_id AND c.id = ra.case_id
WHERE c.dataset_id <> r.dataset_id`,
  },
  {
    id: 'P1',
    table: 'runs',
    description:
      'P1: count(run_attempts) must equal planned_attempts (the manifest is sealed, spec §3.3.4).',
    sql: `${MANIFEST_COUNTS}
SELECT r.org_id, r.id, 'planned ' || r.planned_attempts || ', attempts ' || coalesce(m.attempts, 0) AS detail
FROM runs r LEFT JOIN m ON m.org_id = r.org_id AND m.run_id = r.id
WHERE coalesce(m.attempts, 0) <> r.planned_attempts`,
  },
  {
    id: 'P2',
    table: 'runs',
    description: 'P2: count(distinct case) x repeats must equal planned_attempts (spec §3.3.4).',
    sql: `${MANIFEST_COUNTS}
SELECT r.org_id, r.id,
  'planned ' || r.planned_attempts || ', cases ' || coalesce(m.cases, 0) || ' x repeats ' || r.repeats AS detail
FROM runs r LEFT JOIN m ON m.org_id = r.org_id AND m.run_id = r.id
WHERE coalesce(m.cases, 0) * r.repeats <> r.planned_attempts`,
  },
  {
    id: 'P3',
    table: 'runs',
    description:
      'P3: runs.suite_hash must equal the hash recomputed from the stored (case id, content_hash) pairs of its manifest.',
    sql: `SELECT t.org_id, t.id, 'stored suite_hash does not match the manifest' AS detail
FROM (${RECOMPUTED_SUITE_HASH_SQL}) t
WHERE t.recomputed IS DISTINCT FROM t.stored`,
  },
  {
    id: 'P4',
    table: 'cases',
    description:
      'P4: cases.content_hash must equal the hash recomputed from the stored input, expected, checks, gate_mode and tags (computed in TypeScript).',
    sql: null,
  },
  {
    id: 'A1',
    table: 'orgs',
    description:
      'A1: an organisation with at least one membership row (removed rows count) must have at least one active owner (M2 spec section 4.4, last-owner invariant).',
    // An org with no membership row at all is not reported. The detail is counts only: no user id, name or email.
    sql: `
SELECT o.id AS org_id, o.id,
  'memberships ' || m.total || ', active ' || m.active || ', active owners ' || m.owners AS detail
FROM orgs o
JOIN (
  SELECT org_id,
    count(*) AS total,
    count(*) FILTER (WHERE removed_at IS NULL) AS active,
    count(*) FILTER (WHERE removed_at IS NULL AND role = 'owner') AS owners
  FROM memberships GROUP BY org_id
) m ON m.org_id = o.id
WHERE m.owners = 0`,
  },
];

/** Tables that carry project-consistency rules (R1-R3), and which. SP6 checks this against the catalog. */
export const PROJECT_RULE_TABLES: Readonly<Record<string, readonly AuditRuleId[]>> = {
  runs: ['R1', 'R2'],
  run_attempts: ['R3'],
};

/**
 * Runs `fn` in a READ ONLY transaction and always rolls it back. A write inside fails with SQLSTATE 25006,
 * so a mistake in a rule cannot modify data.
 */
export async function inReadOnlyTransaction<T>(
  client: pg.Client,
  fn: (client: pg.Client) => Promise<T>,
): Promise<T> {
  await client.query('BEGIN READ ONLY');
  try {
    return await fn(client);
  } finally {
    await client.query('ROLLBACK');
  }
}

/** With RLS in force a role that cannot bypass it sees no rows at all: the audit would report a false "clean". */
async function assertSeesAllTenants(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ name: string; bypass: boolean }>(
    'SELECT rolname AS name, (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user',
  );
  const role = rows[0];
  if (role?.bypass !== true) {
    throw new AuditConfigError(
      `db:audit must run as a role that bypasses row-level security (superuser or BYPASSRLS); ` +
        `"${role?.name ?? 'unknown'}" does not, so it would see no tenant's rows and report a false "clean". ` +
        'Use the owner role (DATABASE_MIGRATE_URL), never the application role.',
    );
  }
}

const NIL_UUID = '00000000-0000-0000-0000-000000000000';
const CASE_PAGE = 500;

interface CaseRow {
  org_id: string;
  id: string;
  input: JsonValue;
  expected: JsonValue | null;
  checks: CaseCheck[];
  gate_mode: GateMode;
  tags: string[];
  content_hash: string;
}

/** Rule P4. Keyset-paged so a large `cases` table is never held in memory at once. */
async function auditCaseContentHashes(client: pg.Client): Promise<AuditViolation[]> {
  const found: AuditViolation[] = [];
  let lastOrg = NIL_UUID;
  let lastId = NIL_UUID;
  for (;;) {
    const { rows } = await client.query<CaseRow>(
      `SELECT org_id, id, input, expected, checks, gate_mode, tags, content_hash FROM cases
       WHERE (org_id, id) > ($1::uuid, $2::uuid) ORDER BY org_id, id LIMIT ${String(CASE_PAGE)}`,
      [lastOrg, lastId],
    );
    for (const row of rows) {
      let recomputed: string | null;
      try {
        recomputed = caseContentHash({
          input: row.input,
          expected: row.expected,
          checks: row.checks,
          gateMode: row.gate_mode,
          tags: row.tags,
        });
      } catch {
        recomputed = null; // content with no canonical form is itself a violation
      }
      if (recomputed !== row.content_hash) {
        found.push({
          rule: 'P4',
          table: 'cases',
          orgId: row.org_id,
          id: row.id,
          detail: 'stored content_hash does not match the stored content',
        });
      }
    }
    const last = rows.at(-1);
    if (rows.length < CASE_PAGE || last === undefined) return found;
    lastOrg = last.org_id;
    lastId = last.id;
  }
}

/**
 * Runs every rule against the database `target` points at (a connection URL, or a connected client that the
 * caller keeps ownership of). Read-only. Violations come back ordered by rule, then org, then id.
 */
export async function runAudit(target: string | pg.Client): Promise<AuditViolation[]> {
  const own = typeof target === 'string';
  const client = own ? new pg.Client({ connectionString: target }) : target;
  if (own) await client.connect();
  try {
    await assertSeesAllTenants(client);
    return await inReadOnlyTransaction(client, async (tx) => {
      const found: AuditViolation[] = [];
      for (const rule of AUDIT_RULES) {
        if (rule.sql === null) continue;
        const { rows } = await tx.query<{ org_id: string; id: string; detail?: string }>(rule.sql);
        for (const row of rows) {
          found.push({
            rule: rule.id,
            table: rule.table,
            orgId: row.org_id,
            id: row.id,
            ...(row.detail === undefined ? {} : { detail: row.detail }),
          });
        }
      }
      found.push(...(await auditCaseContentHashes(tx)));
      const order = (v: AuditViolation): string => `${v.rule}|${v.orgId}|${v.id}`;
      return found.sort((a, b) => (order(a) < order(b) ? -1 : 1));
    });
  } finally {
    if (own) await client.end();
  }
}
