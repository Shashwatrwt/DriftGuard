import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * Spec §5 FK-index policy, for the two tables that exceed 1M rows at tier M (docs/adr/0013):
 * every foreign key on run_attempts and results is covered by a VALID, NON-PARTIAL btree index whose
 * leading columns are exactly the FK columns, in order. A partial index (such as
 * results_org_attempt_check_unique, WHERE scorer_kind = 'check') does not count: the planner cannot use it
 * for a query that does not repeat the predicate, and it cannot serve the FK's referential-action lookups.
 */
let db: TestDb;
let owner: pg.Pool;

beforeAll(async () => {
  db = await createTestDatabase({ template: false });
  await db.bootstrapAndMigrate();
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
});
afterAll(async () => {
  await owner.end();
  await db.drop();
});

interface FkRow {
  table_name: string;
  conname: string;
  fk_columns: string[];
  covering_indexes: string[];
}

describe('FK-index policy (run_attempts, results)', () => {
  it('every FK is covered by a valid, non-partial btree index led by the FK columns', async () => {
    const { rows } = await owner.query<FkRow>(
      `SELECT c.conrelid::regclass::text AS table_name,
              c.conname,
              (SELECT array_agg(a.attname::text ORDER BY k.ord)
                 FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS fk_columns,
              COALESCE((SELECT array_agg(ic.relname::text ORDER BY ic.relname)
                 FROM pg_index i
                 JOIN pg_class ic ON ic.oid = i.indexrelid
                 JOIN pg_am am ON am.oid = ic.relam
                WHERE i.indrelid = c.conrelid
                  AND am.amname = 'btree'
                  AND i.indisvalid AND i.indisready
                  AND i.indpred IS NULL
                  AND i.indexprs IS NULL
                  AND (i.indkey::int2[])[0:cardinality(c.conkey) - 1] = c.conkey), '{}') AS covering_indexes
         FROM pg_constraint c
        WHERE c.contype = 'f'
          AND c.conrelid IN ('public.run_attempts'::regclass, 'public.results'::regclass)
        ORDER BY 1, 2`,
    );
    expect(rows.length).toBeGreaterThan(0);
    const uncovered = rows
      .filter((r) => r.covering_indexes.length === 0)
      .map((r) => `${r.table_name}.${r.conname} (${r.fk_columns.join(', ')})`);
    expect(uncovered).toEqual([]);
  });

  it('the results(org_id, attempt_id) FK is covered by results_attempt_idx specifically', async () => {
    const { rows } = await owner.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'results_attempt_idx'`,
    );
    expect(rows.map((r) => r.indexdef)).toEqual([
      expect.stringMatching(/ON public\.results USING btree \(org_id, attempt_id\)$/),
    ]);
  });
});
