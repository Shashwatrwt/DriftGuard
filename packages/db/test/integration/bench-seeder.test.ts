import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { seed } from '../../bench/seed.js';
import type { SeedResult } from '../../bench/seed.js';
import { TIERS, expectedCounts } from '../../bench/tiers.js';
import { createTestDatabase } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';
import pg from 'pg';

/**
 * The benchmark seeder at tier XS, as the app role. The SP5 guard in `db.drop()` runs db:audit when each database is
 * dropped, so a seeder that wrote an audit-unclean manifest (wrong suite_hash, a count that differs from
 * planned_attempts, an attempt pointing at another dataset's case) fails this file.
 */
const tier = TIERS.XS;
let a: TestDb;
let b: TestDb;
let first: SeedResult;
let second: SeedResult;

const urlsOf = (d: TestDb) => ({ app: d.appUrl, owner: d.ownerUrl, superuser: d.ownerUrl });

beforeAll(async () => {
  a = await createTestDatabase();
  b = await createTestDatabase();
  first = await seed(urlsOf(a), tier, 'xs-seed');
  second = await seed(urlsOf(b), tier, 'xs-seed');
}, 120_000);

afterAll(async () => {
  await a.drop();
  await b.drop();
});

describe('bench seeder (tier XS)', () => {
  it('writes exactly the row counts the tier formula gives', () => {
    const e = expectedCounts(tier);
    expect(first.fingerprint.attempts).toBe(e.totalAttempts);
    expect(first.fingerprint.results).toBe(e.totalResults);
    expect(first.fingerprint.runs).toBe(
      tier.large.runs + tier.tinyRuns + tier.small.orgs * tier.small.runs,
    );
  });

  it('is deterministic: the same seed gives the same fingerprint in a second database', () => {
    expect(second.fingerprint).toEqual(first.fingerprint);
  });

  it('a different seed name changes the generated values', async () => {
    const c = await createTestDatabase();
    try {
      const other = await seed(urlsOf(c), tier, 'a-different-seed-name');
      expect(other.fingerprint.latency_sum).not.toBe(first.fingerprint.latency_sum);
    } finally {
      await c.drop();
    }
  }, 60_000);

  it('mints valid UUIDv7 ids (version 7, variant 10) for runs, attempts and results', async () => {
    const client = new pg.Client({ connectionString: a.ownerUrl });
    await client.connect();
    try {
      for (const table of ['runs', 'run_attempts', 'results']) {
        const res = await client.query<{ total: string; ok: string }>(
          `SELECT count(*)::text AS total,
                  count(*) FILTER (WHERE id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')::text AS ok
           FROM ${table}`,
        );
        expect(res.rows[0]?.ok, table).toBe(res.rows[0]?.total);
      }
    } finally {
      await client.end();
    }
  });

  it('the runs-heavy supplement sits in the large org project and has one case, one repeat, one check', async () => {
    const client = new pg.Client({ connectionString: a.ownerUrl });
    await client.connect();
    try {
      const res = await client.query<{ runs: string; attempts: string; results: string }>(
        `SELECT (SELECT count(*) FROM runs WHERE dataset_id = $1)::text AS runs,
                (SELECT count(*) FROM run_attempts ra JOIN runs r ON r.org_id = ra.org_id AND r.id = ra.run_id WHERE r.dataset_id = $1)::text AS attempts,
                (SELECT count(*) FROM results x JOIN run_attempts ra ON ra.org_id = x.org_id AND ra.id = x.attempt_id
                   JOIN runs r ON r.org_id = ra.org_id AND r.id = ra.run_id WHERE r.dataset_id = $1)::text AS results`,
        [first.large.tinyDatasetId],
      );
      expect(res.rows[0]).toEqual({
        runs: String(tier.tinyRuns),
        attempts: String(tier.tinyRuns),
        results: String(tier.tinyRuns),
      });
    } finally {
      await client.end();
    }
  });
});
