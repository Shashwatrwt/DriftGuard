import { MAX_JSONB_TEXT_BYTES } from '@driftguard/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { copyRow, createTestDatabase, newId, pgError, seedOrg } from '../harness/index.js';
import type { M1TableName, PgErrorInfo, SeedIds, TestDb } from '../harness/index.js';
import { withTenant } from '../../src/tenant/with-tenant.js';

/**
 * Spec §8.3 "Constraints": each CHECK accepts a valid row and rejects an invalid one; UNIQUE keys behave.
 * Every attempt runs in its own transaction that is rolled back, so attempts do not affect each other.
 */
let db: TestDb;
let pool: pg.Pool;
let a: SeedIds;
let b: SeedIds;

/** The database backstop: 1.5 MiB of jsonb::text (migration 0003). The 1 MiB policy limit lives in core. */
const LIMIT = MAX_JSONB_TEXT_BYTES;
type Child = Exclude<M1TableName, 'orgs'>;

beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.appUrl, max: 4 });
  a = await seedOrg(pool, 'a');
  b = await seedOrg(pool, 'b');
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

class Rollback extends Error {}

/** Natural-key overrides that make a copied row not collide with the seeded one. */
function fresh(table: Child): Record<string, unknown> {
  const n = newId();
  switch (table) {
    case 'projects':
      return { slug: `s-${n}` };
    case 'datasets':
      return { name: `n-${n}` };
    case 'cases':
      return { key: `k-${n}` };
    case 'agents':
      return { name: `n-${n}` };
    case 'agent_versions':
      return { version: 2, config_hash: `h-${n}` };
    case 'runs':
      return {};
    case 'run_attempts':
      return { repeat_index: 2 };
    case 'results':
      return { check_name: `c-${n}` };
  }
}

async function attempt(
  org: SeedIds,
  table: Child,
  overrides: Record<string, unknown>,
  withFresh = true,
): Promise<PgErrorInfo | null> {
  try {
    return await pgError(() =>
      withTenant(pool, org.orgId, async (tx) => {
        await copyRow(tx, table, { ...(withFresh ? fresh(table) : {}), ...overrides });
        throw new Rollback();
      }),
    );
  } catch (error) {
    if (error instanceof Rollback) return null;
    throw error;
  }
}

const big = { pad: 'a'.repeat(LIMIT) };

describe('CHECK constraints accept valid rows and reject invalid ones (23514)', () => {
  const cases: { table: Child; ok: Record<string, unknown>[]; bad: Record<string, unknown>[] }[] = [
    {
      table: 'cases',
      ok: [
        { revision: 1 },
        { gate_mode: 'hard', tags: ['security'] },
        { gate_mode: 'statistical', tags: [] },
        { input: { a: 1 } },
      ],
      bad: [{ revision: 0 }, { gate_mode: 'soft' }, { input: big }],
    },
    { table: 'agent_versions', ok: [{ version: 2 }], bad: [{ version: 0 }] },
    {
      table: 'runs',
      ok: [
        { mode: 'replay' },
        { repeats: 3 },
        { status: 'running' },
        { status: 'canceled' },
        { trigger: 'ci' },
        { trigger: 'schedule' },
      ],
      bad: [{ mode: 'dry' }, { repeats: 0 }, { status: 'done' }, { trigger: 'cron' }],
    },
    {
      table: 'run_attempts',
      ok: [
        // 0 (the lower bound) is exercised by every createRun attempt; the seeded attempt already holds
        // repeat_index 0, so the upper end of smallint is checked here instead.
        { repeat_index: 32767 },
        { status: 'errored', error_kind: 'infra' },
        { error_kind: 'agent' },
        { output: { text: 'hi' } },
      ],
      bad: [{ repeat_index: -1 }, { status: 'done' }, { error_kind: 'user' }, { output: big }],
    },
    {
      table: 'results',
      ok: [
        { score: 0 },
        { score: 1 },
        { score: 0.5 },
        { status: 'error', score: null, passed: null },
        { details: { why: 'x' } },
      ],
      bad: [
        { scorer_kind: 'rubric' },
        { status: 'maybe' },
        { score: 1.5 },
        { score: -0.1 },
        { status: 'ok', score: null },
        { status: 'error', score: 0.5 },
        { details: big },
      ],
    },
  ];

  for (const { table, ok, bad } of cases) {
    it(`${table}: valid variants are accepted`, async () => {
      for (const overrides of ok) {
        expect(
          await attempt(a, table, overrides),
          `${table} ${JSON.stringify(overrides)}`,
        ).toBeNull();
      }
    });
    it(`${table}: invalid variants are rejected with 23514`, async () => {
      for (const overrides of bad) {
        const error = await attempt(a, table, overrides);
        expect(error?.code, `${table} ${JSON.stringify(overrides).slice(0, 60)}`).toBe('23514');
      }
    });
  }

  it('the size limit is exactly 1.5 MiB of jsonb text: at the limit passes, one byte over fails', async () => {
    // jsonb prints {"pad": "aaa"} (with a space after the colon): 11 bytes of framing around the value.
    const atLimit = { pad: 'a'.repeat(LIMIT - 11) };
    const over = { pad: 'a'.repeat(LIMIT - 10) };
    expect(await attempt(a, 'cases', { input: atLimit })).toBeNull();
    expect((await attempt(a, 'cases', { input: over }))?.code).toBe('23514');
  });
});

describe('UNIQUE keys', () => {
  it.each([
    ['projects', {}],
    ['datasets', {}],
    ['cases', {}],
    ['agents', {}],
    ['agent_versions', {}],
    ['run_attempts', {}],
    ['results', {}],
  ] as [Child, Record<string, unknown>][])(
    '%s: a duplicate natural key is rejected (23505)',
    async (table, overrides) => {
      const error = await attempt(a, table, overrides, false);
      expect(error?.code).toBe('23505');
    },
  );

  it('agent_versions: same config_hash with a new version, and a new config_hash with the same version, are both rejected', async () => {
    expect((await attempt(a, 'agent_versions', { version: 7 }, false))?.code).toBe('23505');
    expect((await attempt(a, 'agent_versions', { config_hash: 'other' }, false))?.code).toBe(
      '23505',
    );
  });

  it('runs: idempotency_key is unique per org when set; NULL keys never collide; other orgs may reuse a key', async () => {
    // This test commits copies of a run that have no attempts, so P1-P3 of db:audit rightly flag them (SP5).
    db.allowAuditViolations('UNIQUE-key test commits runs copied by raw SQL without a manifest');
    expect(await attempt(a, 'runs', {})).toBeNull();
    await withTenant(pool, a.orgId, async (tx) => {
      await copyRow(tx, 'runs', { idempotency_key: 'key-1' });
      await copyRow(tx, 'runs', { idempotency_key: 'key-2' });
    });
    const dup = await attempt(a, 'runs', { idempotency_key: 'key-1' });
    expect(dup?.code).toBe('23505');
    await withTenant(pool, b.orgId, (tx) => copyRow(tx, 'runs', { idempotency_key: 'key-1' }));
  });

  it('the primary key is composite: the same id may exist in two orgs', async () => {
    // projects.id of A reused in B; slug differs so only the PK is in question.
    const error = await attempt(b, 'projects', { id: a.projectId });
    expect(error).toBeNull();
  });
});
