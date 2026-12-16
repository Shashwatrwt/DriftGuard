import {
  MAX_JSON_BYTES,
  MAX_JSON_DEPTH,
  MAX_JSONB_TEXT_BYTES,
  caseContentHash,
  jsonbTextBytes,
} from '@driftguard/core';
import type { JsonValue } from '@driftguard/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ValidationError } from '../../src/index.js';
import { countRows, newId, openWorld, pgError, rawTenantTx } from '../harness/index.js';
import type { World } from '../harness/index.js';

/**
 * Spec §2.6, §8.3 "Untrusted data". Hostile strings (SQL metacharacters, huge and deeply nested JSON, NUL
 * and lone surrogates) must round-trip as data or be rejected cleanly. Probed against Postgres 17 in
 * M1b-2a: NUL is rejected by `text` (22021) and `jsonb` (22P05); a lone surrogate is rejected by `jsonb`
 * (22P02) and SILENTLY REPLACED by U+FFFD in `text`. NUL and lone surrogates therefore cannot round-trip, and
 * are refused at the Zod boundary instead (spec r6 amends §8.3).
 */
let w: World;
let S: World['seed'];
beforeAll(async () => {
  w = await openWorld('ud', { cases: 1, repeats: 1 });
  S = w.seed;
});
afterAll(async () => {
  await w.close();
});

const NUL = 'a\u0000b';
const LONE_HIGH = 'a\uD800b';
const LONE_LOW = 'a\uDC00b';

const HOSTILE = [
  "'; DROP TABLE cases; --",
  '" OR "1"="1',
  "Robert'); DELETE FROM runs; --",
  '$1 $$ $tag$ $tag$',
  '\\ \\\\ \\x00 \\u0000 %_ {{x}} ${x} <script>alert(1)</script>',
  'line1\nline2\r\n\ttab',
  'emoji \u{1F600} and a combining mark é and RTL ‮override',
  'x'.repeat(10_000),
  '',
];

async function tablesIntact(): Promise<void> {
  const { rows } = await w.owner.query<{ n: string }>(
    "SELECT count(*) AS n FROM pg_tables WHERE schemaname = 'public'",
  );
  expect(Number(rows[0]?.n)).toBeGreaterThanOrEqual(9);
}

describe('hostile strings round-trip as data', () => {
  it.each(HOSTILE.map((s, i) => [`#${String(i)} ${JSON.stringify(s.slice(0, 24))}`, s] as const))(
    'value %s is stored and returned unchanged through every text and jsonb path',
    async (_name, s) => {
      const clean = s.length === 0 ? 'empty' : s;
      const out = await w.database.withTenant(S.orgId, async (r) => {
        const dataset = await r.datasets.create({
          projectId: S.projectId,
          name: clean.slice(0, 200),
          description: s,
        });
        const { case: c } = await r.cases.createRevision({
          datasetId: dataset.id,
          key: clean.slice(0, 256),
          input: { [clean]: s, nested: [s, { [s]: s }] },
          expected: s,
          checks: [{ name: clean.slice(0, 128), kind: 'contains', params: { needle: s } }],
          tags: [clean.slice(0, 64)],
        });
        const agent = await r.agents.create({ projectId: S.projectId, name: clean.slice(0, 200) });
        const { version } = await r.agentVersions.getOrCreate({
          agentId: agent.id,
          config: { prompt: s === '' ? 'p' : s, model: 'm', params: { s } },
        });
        const { run } = await r.runs.createRun({
          projectId: S.projectId,
          datasetId: dataset.id,
          agentVersionId: version.id,
          mode: 'live',
          repeats: 1,
          trigger: 'manual',
          engineVersion: 'e',
          idempotencyKey: clean.slice(0, 255),
        });
        const attempt = (await r.runAttempts.listByRun(run.id))[0];
        const result = await r.results.insert({
          attemptId: attempt?.id ?? '',
          checkName: clean.slice(0, 128),
          status: 'ok',
          score: 1,
          passed: true,
          details: { s, [s]: [s] },
        });
        return { dataset, c, version, run, result };
      });
      expect(out.dataset.description).toBe(s);
      expect(out.c.input).toEqual({ [clean]: s, nested: [s, { [s]: s }] });
      expect(out.c.expected).toBe(s);
      expect(out.c.key).toBe(clean.slice(0, 256));
      expect(out.version.config).toMatchObject({ params: { s } });
      expect(out.run.idempotencyKey).toBe(clean.slice(0, 255));
      expect(out.result.details).toEqual({ s, [s]: [s] });
      await tablesIntact();
    },
  );

  it('floats and edge numbers keep their content_hash through jsonb (the audit recomputes it)', async () => {
    const input: JsonValue = {
      sum: 0.1 + 0.2,
      huge: 1e21,
      tiny: 5e-324,
      max: Number.MAX_VALUE,
      int: 123456789012345680000,
      negZero: -0,
      list: [1.5, -2.25, 1e-7],
    };
    const { case: c } = await w.database.withTenant(S.orgId, async (r) => {
      const d = await r.datasets.create({ projectId: S.projectId, name: 'numbers' });
      return r.cases.createRevision({ datasetId: d.id, key: 'n', input });
    });
    const stored = await w.database.withTenant(S.orgId, (r) => r.cases.get(c.id));
    expect(
      caseContentHash({
        input: stored?.input as JsonValue,
        expected: stored?.expected as JsonValue | null,
        checks: stored?.checks as never,
        gateMode: 'statistical',
        tags: [],
      }),
    ).toBe(c.contentHash);
  });
});

describe('NUL characters and lone surrogates are rejected cleanly at the boundary', () => {
  type Attempt = [name: string, call: (bad: string) => Promise<unknown>, table: string];
  const withRepos = <T>(fn: (r: import('../../src/index.js').TenantRepos) => Promise<T>) =>
    w.database.withTenant(S.orgId, fn);
  const ATTEMPTS: Attempt[] = [
    [
      'JSON value',
      (b) =>
        withRepos((r) =>
          r.cases.createRevision({ datasetId: S.datasetId, key: 'bad', input: { k: b } }),
        ),
      'cases',
    ],
    [
      'JSON key',
      (b) =>
        withRepos((r) =>
          r.cases.createRevision({ datasetId: S.datasetId, key: 'bad', input: { [b]: 1 } }),
        ),
      'cases',
    ],
    [
      'JSON string at the root',
      (b) =>
        withRepos((r) => r.cases.createRevision({ datasetId: S.datasetId, key: 'bad', input: b })),
      'cases',
    ],
    [
      'expected',
      (b) =>
        withRepos((r) =>
          r.cases.createRevision({ datasetId: S.datasetId, key: 'bad', input: {}, expected: [b] }),
        ),
      'cases',
    ],
    [
      'case key',
      (b) =>
        withRepos((r) => r.cases.createRevision({ datasetId: S.datasetId, key: b, input: {} })),
      'cases',
    ],
    [
      'tag',
      (b) =>
        withRepos((r) =>
          r.cases.createRevision({ datasetId: S.datasetId, key: 'bad', input: {}, tags: [b] }),
        ),
      'cases',
    ],
    [
      'check name',
      (b) =>
        withRepos((r) =>
          r.cases.createRevision({
            datasetId: S.datasetId,
            key: 'bad',
            input: {},
            checks: [{ name: b, kind: 'k' }],
          }),
        ),
      'cases',
    ],
    [
      'check param',
      (b) =>
        withRepos((r) =>
          r.cases.createRevision({
            datasetId: S.datasetId,
            key: 'bad',
            input: {},
            checks: [{ name: 'n', kind: 'k', params: { p: b } }],
          }),
        ),
      'cases',
    ],
    [
      'dataset name',
      (b) => withRepos((r) => r.datasets.create({ projectId: S.projectId, name: b })),
      'datasets',
    ],
    [
      'dataset description',
      (b) =>
        withRepos((r) =>
          r.datasets.create({ projectId: S.projectId, name: 'bad-desc', description: b }),
        ),
      'datasets',
    ],
    [
      'agent name',
      (b) => withRepos((r) => r.agents.create({ projectId: S.projectId, name: b })),
      'agents',
    ],
    [
      'agent prompt',
      (b) =>
        withRepos((r) =>
          r.agentVersions.getOrCreate({ agentId: S.agentId, config: { prompt: b, model: 'm' } }),
        ),
      'agent_versions',
    ],
    [
      'agent param',
      (b) =>
        withRepos((r) =>
          r.agentVersions.getOrCreate({
            agentId: S.agentId,
            config: { prompt: 'p', model: 'm', params: { x: b } },
          }),
        ),
      'agent_versions',
    ],
    [
      'project name',
      (b) => withRepos((r) => r.projects.create({ slug: 'bad-name', name: b })),
      'projects',
    ],
    [
      'idempotency key',
      (b) =>
        withRepos((r) =>
          r.runs.createRun({
            projectId: S.projectId,
            datasetId: S.datasetId,
            agentVersionId: S.agentVersionId,
            mode: 'live',
            repeats: 1,
            trigger: 'manual',
            engineVersion: 'e',
            idempotencyKey: b,
          }),
        ),
      'runs',
    ],
    [
      'engine version',
      (b) =>
        withRepos((r) =>
          r.runs.createRun({
            projectId: S.projectId,
            datasetId: S.datasetId,
            agentVersionId: S.agentVersionId,
            mode: 'live',
            repeats: 1,
            trigger: 'manual',
            engineVersion: b,
          }),
        ),
      'runs',
    ],
    [
      'git ref',
      (b) =>
        withRepos((r) =>
          r.runs.createRun({
            projectId: S.projectId,
            datasetId: S.datasetId,
            agentVersionId: S.agentVersionId,
            mode: 'live',
            repeats: 1,
            trigger: 'manual',
            engineVersion: 'e',
            gitRef: b,
          }),
        ),
      'runs',
    ],
    [
      'result check name',
      (b) =>
        withRepos((r) =>
          r.results.insert({ attemptId: S.attemptId, checkName: b, status: 'ok', score: 1 }),
        ),
      'results',
    ],
    [
      'result details',
      (b) =>
        withRepos((r) =>
          r.results.insert({
            attemptId: S.attemptId,
            checkName: 'bad-details',
            status: 'ok',
            score: 1,
            details: { b },
          }),
        ),
      'results',
    ],
    ['Q4 check name', (b) => withRepos((r) => r.scores.perCase(S.runId, b)), 'cases'],
  ];

  describe.each([
    ['NUL', NUL],
    ['a lone high surrogate', LONE_HIGH],
    ['a lone low surrogate', LONE_LOW],
  ])('%s', (_label, bad) => {
    it.each(ATTEMPTS)(
      'in %s: ValidationError, nothing written, value not echoed',
      async (_n, call, table) => {
        const before = await countRows(w.app, S.orgId, table);
        const err = await call(bad).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ValidationError);
        expect((err as Error).message).not.toContain(bad);
        expect(await countRows(w.app, S.orgId, table)).toBe(before);
      },
    );
  });

  it('a valid surrogate pair and U+FFFD itself are accepted and round-trip', async () => {
    const s = 'pair \u{1F600} and replacement �';
    const { case: c } = await w.database.withTenant(S.orgId, (r) =>
      r.cases.createRevision({ datasetId: S.datasetId, key: s, input: { s }, tags: [s] }),
    );
    expect(c.key).toBe(s);
    expect(c.input).toEqual({ s });
    expect(c.tags).toEqual([s]);
  });

  it('PROBE (documents the reason): raw Postgres rejects NUL and lone-surrogate jsonb, and silently rewrites a lone surrogate in text', async () => {
    const insertDataset = (name: string) =>
      rawTenantTx(w.app, S.orgId, (tx) =>
        tx.execute(sql`INSERT INTO datasets (org_id, id, project_id, name)
          VALUES (${S.orgId}, ${newId()}, ${S.projectId}, ${name}) RETURNING name`),
      );
    const insertCase = (json: string) =>
      rawTenantTx(w.app, S.orgId, (tx) =>
        tx.execute(sql`INSERT INTO cases (org_id, id, dataset_id, key, revision, input, content_hash)
          VALUES (${S.orgId}, ${newId()}, ${S.datasetId}, ${`probe-${newId()}`}, 1, ${json}::jsonb, 'probe')`),
      );
    expect((await pgError(() => insertDataset(NUL)))?.code).toBe('22021'); // text: invalid UTF-8 byte 0x00
    expect((await pgError(() => insertCase(JSON.stringify({ k: NUL }))))?.code).toBe('22P05'); // jsonb: \u0000
    expect((await pgError(() => insertCase(JSON.stringify({ [NUL]: 1 }))))?.code).toBe('22P05');
    expect((await pgError(() => insertCase(JSON.stringify({ k: LONE_HIGH }))))?.code).toBe('22P02');
    expect((await pgError(() => insertCase(JSON.stringify({ [LONE_HIGH]: 1 }))))?.code).toBe(
      '22P02',
    );
    const unique = newId(); // names are unique per project: do not depend on what other tests stored
    const res = await insertDataset(`${LONE_HIGH}${unique}`); // accepted... and corrupted
    expect((res.rows[0] as { name: string }).name).toBe(`a\uFFFDb${unique}`);
    w.db.allowAuditViolations(
      'untrusted-data PROBE: stores a deliberately mismatching content_hash',
    );
    await insertCase('{"ok":true}'); // 'probe' is not a real hash: gives the guard something to allow
  });
});

describe('size limit (1 MiB of canonical JSON, spec §2.6)', () => {
  const bigString = (canonicalBytes: number): string => 'x'.repeat(canonicalBytes - 2); // quotes add 2
  const rev = (key: string, input: JsonValue) =>
    w.database.withTenant(S.orgId, (r) =>
      r.cases.createRevision({ datasetId: S.datasetId, key, input }),
    );

  it('a JSON string of exactly MAX_JSON_BYTES is accepted and round-trips; one byte more is a ValidationError', async () => {
    const at = bigString(MAX_JSON_BYTES);
    const { case: c } = await rev('big-at-limit', at);
    expect(c.input).toBe(at);
    const stored = await w.database.withTenant(S.orgId, (r) => r.cases.get(c.id));
    expect((stored?.input as string).length).toBe(MAX_JSON_BYTES - 2);
    const before = await countRows(w.app, S.orgId, 'cases');
    await expect(rev('big-over', bigString(MAX_JSON_BYTES + 1))).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(await countRows(w.app, S.orgId, 'cases')).toBe(before);
  });

  it('counts bytes, not characters', async () => {
    const twoByte = 'é'.repeat(MAX_JSON_BYTES / 2); // 1 MiB of 2-byte characters + 2 quotes: over
    await expect(rev('big-bytes', twoByte)).rejects.toBeInstanceOf(ValidationError);
  });

  /**
   * Spec §2.6 (r6): a JSON value of exactly 1 MiB of canonical (compact) JSON is accepted and round-trips.
   * Before migration 0003 the database CHECK measured `jsonb::text` against 1 MiB, which adds a space after every
   * ":" and ",", so a value the boundary accepted was refused by the CHECK. The CHECK is now a 1.5 MiB backstop
   * and the boundary measures the same text form (`jsonbTextBytes`), so the two cannot disagree.
   */
  describe('1 MiB of compact JSON at the limit round-trips', () => {
    const compactBytes = (v: JsonValue): number => Buffer.byteLength(JSON.stringify(v), 'utf8');
    const object: JsonValue = (() => {
      const overhead = compactBytes({ s: '' });
      return { s: 'x'.repeat(MAX_JSON_BYTES - overhead) };
    })();
    /** [0,0,...,0,"xxx"]: single-digit elements are the worst case for jsonb text growth (about 1.5x). */
    const array: JsonValue = (() => {
      const zeros = 500_000;
      const base = compactBytes(Array<number>(zeros).fill(0));
      const tail = MAX_JSON_BYTES - base - 3; // the extra element costs a comma and two quotes
      return [...Array<number>(zeros).fill(0), 'x'.repeat(tail)];
    })();

    it('fixtures are exactly MAX_JSON_BYTES of compact JSON', () => {
      expect(compactBytes(object)).toBe(MAX_JSON_BYTES);
      expect(compactBytes(array)).toBe(MAX_JSON_BYTES);
    });

    it.each([
      ['an object', () => object],
      ['an array of small numbers', () => array],
    ])('cases.input: %s', async (_n, value) => {
      const { case: c } = await rev(`limit-${_n}`, value());
      expect(c.input).toEqual(value());
    });

    it('results.details: an object at the limit', async () => {
      const row = await w.database.withTenant(S.orgId, (r) =>
        r.results.insert({
          attemptId: S.attemptId,
          checkName: 'limit-details',
          status: 'ok',
          score: 1,
          details: object,
        }),
      );
      expect(row.details).toEqual(object);
    });

    it('run_attempts.output: an object at the limit (written the way the M3 runner will: raw UPDATE as the app role)', async () => {
      const text = JSON.stringify(object);
      await rawTenantTx(w.app, S.orgId, (tx) =>
        tx.execute(sql`UPDATE run_attempts SET output = ${text}::jsonb WHERE id = ${S.attemptId}`),
      );
      const back = await w.database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(S.runId));
      expect(back.find((a) => a.id === S.attemptId)?.output).toEqual(object);
    });
  });

  describe('the jsonb text form is measured at the boundary too', () => {
    // 1e300 is 6 compact bytes and 301 bytes of jsonb text (docs/results/m1b2a-probes.txt).
    const numbers = (n: number): JsonValue => Array<number>(n).fill(1e300);

    it('refuses, as a ValidationError, small compact JSON whose database text form exceeds the backstop', async () => {
      expect(Buffer.byteLength(JSON.stringify(numbers(5191)))).toBeLessThan(MAX_JSON_BYTES);
      expect(jsonbTextBytes(numbers(5191))).toBeGreaterThan(MAX_JSONB_TEXT_BYTES);
      const before = await countRows(w.app, S.orgId, 'cases');
      await expect(rev('exp-over', numbers(5191))).rejects.toBeInstanceOf(ValidationError);
      expect(await countRows(w.app, S.orgId, 'cases')).toBe(before);
    });

    it('accepts the same shape one step under, and the database stores exactly the size the boundary computed', async () => {
      const input = numbers(5190);
      const { case: c } = await rev('exp-fits', input);
      expect(c.input).toEqual(input);
      const { rows } = await w.owner.query<{ bytes: number }>(
        'SELECT octet_length(input::text) AS bytes FROM cases WHERE id = $1',
        [c.id],
      );
      expect(rows[0]?.bytes).toBe(jsonbTextBytes(input));
    });
  });

  it('the database CHECK is a backstop for any writer, owner role included: writes over 1.5 MiB of jsonb text fail with 23514', async () => {
    // BYPASSRLS does not bypass a CHECK. A string of n bytes prints as n + 2 bytes of text.
    const writeOutput = (n: number) =>
      w.owner.query(
        `UPDATE run_attempts SET output = to_jsonb(repeat('x', $1::int)) WHERE id = $2`,
        [n, S.attemptId],
      );
    expect(await pgError(() => writeOutput(MAX_JSONB_TEXT_BYTES - 2))).toBeNull(); // exactly at the limit
    const over = await pgError(() => writeOutput(MAX_JSONB_TEXT_BYTES - 1)); // one byte over
    expect([over?.code, over?.constraint]).toEqual(['23514', 'run_attempts_output_size_check']);
    const insertOver = await pgError(() =>
      w.owner.query(
        `INSERT INTO results (org_id, id, attempt_id, check_name, status, score, details)
         VALUES ($1, $2, $3, 'owner-big', 'ok', 1, to_jsonb(repeat('x', $4::int)))`,
        [S.orgId, newId(), S.attemptId, MAX_JSONB_TEXT_BYTES - 1],
      ),
    );
    expect([insertOver?.code, insertOver?.constraint]).toEqual([
      '23514',
      'results_details_size_check',
    ]);
  });

  it('the database CHECK is the backstop for any writer: raw app-role writes over 1.5 MiB fail with 23514', async () => {
    const over = (): ReturnType<typeof sql> =>
      sql`to_jsonb(repeat('x', ${MAX_JSONB_TEXT_BYTES + 1}))`;
    const caseErr = await pgError(() =>
      rawTenantTx(w.app, S.orgId, (tx) =>
        tx.execute(sql`INSERT INTO cases (org_id, id, dataset_id, key, revision, input, content_hash)
          VALUES (${S.orgId}, ${newId()}, ${S.datasetId}, 'raw-big', 1, ${over()}, 'x')`),
      ),
    );
    expect([caseErr?.code, caseErr?.constraint]).toEqual(['23514', 'cases_input_size_check']);
    const outErr = await pgError(() =>
      rawTenantTx(w.app, S.orgId, (tx) =>
        tx.execute(sql`UPDATE run_attempts SET output = ${over()} WHERE id = ${S.attemptId}`),
      ),
    );
    expect([outErr?.code, outErr?.constraint]).toEqual(['23514', 'run_attempts_output_size_check']);
    const detErr = await pgError(() =>
      rawTenantTx(w.app, S.orgId, (tx) =>
        tx.execute(sql`INSERT INTO results (org_id, id, attempt_id, check_name, status, score, details)
          VALUES (${S.orgId}, ${newId()}, ${S.attemptId}, 'raw-big', 'ok', 1, ${over()})`),
      ),
    );
    expect([detErr?.code, detErr?.constraint]).toEqual(['23514', 'results_details_size_check']);
  });
});

describe('deeply nested JSON', () => {
  const nest = (levels: number): JsonValue => {
    let v: JsonValue = [];
    for (let i = 1; i < levels; i++) v = [v];
    return v;
  };
  const rev = (key: string, input: JsonValue) =>
    w.database.withTenant(S.orgId, (r) =>
      r.cases.createRevision({ datasetId: S.datasetId, key, input }),
    );

  it(`nesting at the limit (${String(MAX_JSON_DEPTH)}) is accepted and round-trips`, async () => {
    const input = nest(MAX_JSON_DEPTH);
    const { case: c } = await rev('deep-at-limit', input);
    expect(c.input).toEqual(input);
  });

  it('one level deeper is a ValidationError', async () => {
    await expect(rev('deep-over', nest(MAX_JSON_DEPTH + 1))).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it('a 100,000-deep array is rejected cleanly: no stack overflow, no database round trip', async () => {
    const before = await countRows(w.app, S.orgId, 'cases');
    const err = await rev('deep-hostile', nest(100_000)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err).not.toBeInstanceOf(RangeError);
    expect(await countRows(w.app, S.orgId, 'cases')).toBe(before);
  });

  it('depth is also limited inside check params and agent config', async () => {
    await expect(
      w.database.withTenant(S.orgId, (r) =>
        r.cases.createRevision({
          datasetId: S.datasetId,
          key: 'deep-param',
          input: {},
          checks: [{ name: 'n', kind: 'k', params: { p: nest(100_000) } }],
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      w.database.withTenant(S.orgId, (r) =>
        r.agentVersions.getOrCreate({
          agentId: S.agentId,
          config: { prompt: 'p', model: 'm', params: { p: nest(100_000) } },
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
