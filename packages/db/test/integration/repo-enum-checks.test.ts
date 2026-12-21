import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ATTEMPT_STATUSES,
  AUDIT_ACTIONS,
  ERROR_KINDS,
  GATE_MODES,
  ORG_ROLES,
  RESULT_STATUSES,
  RUN_MODES,
  RUN_STATUSES,
  RUN_TRIGGERS,
  SCORER_KINDS,
  attemptStatusSchema,
  auditActionSchema,
  errorKindSchema,
  gateModeSchema,
  orgRoleSchema,
  resultStatusSchema,
  runModeSchema,
  runStatusSchema,
  runTriggerSchema,
  scorerKindSchema,
} from '@driftguard/core';

import { createTestDatabase } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * Spec §14 / D6: every `CHECK (col IN (...))` in the database equals the TypeScript union (the const array)
 * and the Zod enum. M1a tested accept/reject behaviour only; this closes the "union side" gap.
 */
let db: TestDb;
let pool: pg.Pool;

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.appUrl, max: 2 });
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

interface Registered {
  table: string;
  column: string;
  values: readonly string[];
  zod: readonly string[];
}
const REGISTRY: Record<string, Registered> = {
  cases_gate_mode_check: {
    table: 'cases',
    column: 'gate_mode',
    values: GATE_MODES,
    zod: gateModeSchema.options,
  },
  runs_mode_check: { table: 'runs', column: 'mode', values: RUN_MODES, zod: runModeSchema.options },
  runs_status_check: {
    table: 'runs',
    column: 'status',
    values: RUN_STATUSES,
    zod: runStatusSchema.options,
  },
  runs_trigger_check: {
    table: 'runs',
    column: 'trigger',
    values: RUN_TRIGGERS,
    zod: runTriggerSchema.options,
  },
  run_attempts_status_check: {
    table: 'run_attempts',
    column: 'status',
    values: ATTEMPT_STATUSES,
    zod: attemptStatusSchema.options,
  },
  run_attempts_error_kind_check: {
    table: 'run_attempts',
    column: 'error_kind',
    values: ERROR_KINDS,
    zod: errorKindSchema.options,
  },
  results_status_check: {
    table: 'results',
    column: 'status',
    values: RESULT_STATUSES,
    zod: resultStatusSchema.options,
  },
  results_scorer_kind_check: {
    table: 'results',
    column: 'scorer_kind',
    values: SCORER_KINDS,
    zod: scorerKindSchema.options,
  },
  // M2b-1 (M2 spec §3.3, N24): the CHECK list equals the TS union.
  memberships_role_check: {
    table: 'memberships',
    column: 'role',
    values: ORG_ROLES,
    zod: orgRoleSchema.options,
  },
  audit_events_action_check: {
    table: 'audit_events',
    column: 'action',
    values: AUDIT_ACTIONS,
    zod: auditActionSchema.options,
  },
};

interface DbCheck {
  name: string;
  table: string;
  def: string;
}
async function dbChecks(): Promise<DbCheck[]> {
  const res = await pool.query<DbCheck>(`
    SELECT c.conname AS name, c.conrelid::regclass::text AS "table", pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c WHERE c.contype = 'c' AND c.connamespace = 'public'::regnamespace`);
  return res.rows;
}

/** Enum-style checks render as `= ANY (ARRAY['a'::text, ...])`, or `= 'a'::text` for one value. */
function parseEnum(def: string): { column: string; values: string[] } | null {
  const many =
    /^CHECK \(\(?\(?(\w+)\)?(?:::text)? = ANY \((?:\()?ARRAY\[(.*)\]\)?(?:::text\[\])?\)\)?\)$/.exec(
      def,
    );
  const one = /^CHECK \(\(?(\w+) = '([^']*)'::text\)\)$/.exec(def);
  if (many?.[1] !== undefined && many[2] !== undefined) {
    return {
      column: many[1],
      values: [...many[2].matchAll(/'([^']*)'::text/g)].map((m) => m[1] ?? ''),
    };
  }
  if (one?.[1] !== undefined && one[2] !== undefined) return { column: one[1], values: [one[2]] };
  return null;
}

describe('enum CHECK constraints vs TS unions and Zod enums', () => {
  it('every registered CHECK exists, on the expected column, with exactly the TS/Zod values', async () => {
    const checks = new Map((await dbChecks()).map((c) => [c.name, c]));
    for (const [name, reg] of Object.entries(REGISTRY)) {
      const found = checks.get(name);
      expect(found, `constraint ${name} missing`).toBeDefined();
      const parsed = parseEnum(found?.def ?? '');
      expect(parsed, `could not parse ${name}: ${found?.def ?? ''}`).not.toBeNull();
      expect(found?.table).toBe(reg.table);
      expect(parsed?.column).toBe(reg.column);
      expect([...(parsed?.values ?? [])].sort(), `${name} vs TS union`).toEqual(
        [...reg.values].sort(),
      );
      expect([...reg.zod].sort(), `${name} vs Zod enum`).toEqual([...reg.values].sort());
    }
  });

  it('every enum-style CHECK in the database is registered (a new enum CHECK needs a TS union and Zod enum)', async () => {
    const enumLike = (await dbChecks()).filter((c) => parseEnum(c.def) !== null).map((c) => c.name);
    expect(enumLike.sort()).toEqual(Object.keys(REGISTRY).sort());
  });
});
