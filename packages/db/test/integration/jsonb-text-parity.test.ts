import { jsonbTextBytes } from '@driftguard/core';
import type { JsonValue } from '@driftguard/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * Parity of core's `jsonbTextBytes` (the boundary's emulation) with what PostgreSQL prints. The size CHECKs
 * measure `octet_length(col::text)`; if the emulation under-counts, a value passes the boundary and the CHECK
 * refuses it as a raw constraint error; if it over-counts, valid input is refused. Either is a bug.
 * Documents are sent to Postgres as JSON text exactly as the repositories send them.
 */
let db: TestDb;
let pool: pg.Pool;
beforeAll(async () => {
  db = await createTestDatabase();
  pool = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

/** Bytes of `jsonb::text` for each document (sent as JSON text), in order. */
async function postgresSizes(docs: JsonValue[]): Promise<number[]> {
  const texts = docs.map((d) => JSON.stringify(d));
  const { rows } = await pool.query<{ bytes: number }>(
    `SELECT octet_length(t::jsonb::text) AS bytes FROM unnest($1::text[]) WITH ORDINALITY AS u(t, n) ORDER BY n`,
    [texts],
  );
  return rows.map((r) => r.bytes);
}

async function expectParity(docs: JsonValue[]): Promise<void> {
  const actual = await postgresSizes(docs);
  expect(actual).toHaveLength(docs.length);
  docs.forEach((doc, i) => {
    const text = JSON.stringify(doc);
    expect(jsonbTextBytes(doc), `document ${text.slice(0, 80)}`).toBe(actual[i]);
  });
}

/** Deterministic PRNG (mulberry32): a failure is reproducible from the seed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const EDGE_NUMBERS = [
  0,
  1,
  -1,
  7,
  -5,
  10,
  100,
  0.1,
  0.5,
  -0.5,
  123.45,
  1e21,
  1e22,
  1e-6,
  1e-7,
  1.5e-7,
  -1.5e-7,
  1e100,
  1e300,
  -1e300,
  1e-300,
  5e-324,
  -5e-324,
  2.2250738585072014e-308,
  Number.MAX_VALUE,
  -Number.MAX_VALUE,
  Number.MIN_VALUE,
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
  2 ** 53,
  123456789012345680000,
  9.999999999999999e22,
  4.35,
  0.000001,
  0.0000012345,
  1.2345e-5,
  12345678.9,
  -0,
];

describe('jsonbTextBytes matches PostgreSQL 17 jsonb::text', () => {
  it('scalars and empty containers', async () => {
    await expectParity([null, true, false, '', [], {}, [[]], [{}], { a: {} }, { '': 1 }]);
  });

  it('numbers: edge cases (exponent forms, tiny, huge, negative zero)', async () => {
    await expectParity(EDGE_NUMBERS);
    await expectParity([EDGE_NUMBERS]);
  });

  it('numbers: 3,000 random doubles (random bit patterns, integers, short decimals, powers of ten)', async () => {
    const rand = prng(20261215);
    const view = new DataView(new ArrayBuffer(8));
    const numbers: number[] = [];
    while (numbers.length < 3000) {
      const kind = Math.floor(rand() * 5);
      let n: number;
      if (kind === 0) {
        view.setUint32(0, Math.floor(rand() * 2 ** 32));
        view.setUint32(4, Math.floor(rand() * 2 ** 32));
        n = view.getFloat64(0);
      } else if (kind === 1) {
        n = Math.round((rand() - 0.5) * 2 ** 53);
      } else if (kind === 2) {
        n = Math.round((rand() - 0.5) * 1e8) / 10 ** Math.floor(rand() * 9);
      } else if (kind === 3) {
        n = (rand() < 0.5 ? -1 : 1) * 10 ** Math.floor((rand() - 0.5) * 640);
      } else {
        n = (rand() - 0.5) * 10 ** Math.floor((rand() - 0.5) * 60);
      }
      if (Number.isFinite(n)) numbers.push(n);
    }
    await expectParity(numbers);
  });

  it('strings: every ASCII character alone and in a key', async () => {
    const ascii = Array.from({ length: 128 }, (_, c) => String.fromCharCode(c)).filter(
      (c) => c !== '\u0000', // NUL cannot be stored (spec §8.3, r6); the boundary refuses it
    );
    await expectParity(ascii);
    await expectParity(ascii.map((c) => ({ [c]: c })));
  });

  it('strings: multi-byte characters, astral code points, DEL, and escapes together', async () => {
    await expectParity([
      'é',
      '€',
      '😀',
      '𝒳',
      '\u007f',
      '  ',
      '�',
      'a"b\\c\nd\te\u0001f\u001fg',
      'Ω'.repeat(1000),
      '😀'.repeat(1000),
      { 'é€😀': ['é€😀', { '😀': '\n' }] },
    ]);
  });

  it('structure: separators for arrays and objects at several sizes and depths', async () => {
    const wide = Array.from({ length: 1000 }, (_, i) => i);
    const keyed = Object.fromEntries(wide.map((i) => [`k${String(i)}`, i]));
    const deep = (n: number): JsonValue => {
      let v: JsonValue = 0;
      for (let i = 0; i < n; i++) v = i % 2 === 0 ? [v] : { a: v };
      return v;
    };
    await expectParity([wide, keyed, deep(1), deep(2), deep(64), [wide, keyed, deep(10)]]);
  });

  it('random documents: 3,000 mixed structures', async () => {
    const rand = prng(1215);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
    const randomString = (): string => {
      const length = Math.floor(rand() * 24);
      let s = '';
      for (let i = 0; i < length; i++) {
        const kind = rand();
        if (kind < 0.5) s += String.fromCharCode(32 + Math.floor(rand() * 95));
        else if (kind < 0.65) s += String.fromCharCode(1 + Math.floor(rand() * 31));
        else if (kind < 0.7) s += pick(['"', '\\', '\u007f', '/']);
        else if (kind < 0.85) s += String.fromCharCode(0x80 + Math.floor(rand() * 0x780));
        else if (kind < 0.93) s += String.fromCharCode(0x800 + Math.floor(rand() * 0xd000));
        else s += String.fromCodePoint(0x10000 + Math.floor(rand() * 0xfffff));
      }
      return s;
    };
    const randomNumber = (): number =>
      pick([...EDGE_NUMBERS, rand() * 1e6, -rand(), 10 ** Math.floor(rand() * 40)]);
    const randomValue = (depth: number): JsonValue => {
      const kind = Math.floor(rand() * (depth >= 4 ? 5 : 8));
      switch (kind) {
        case 0:
          return null;
        case 1:
          return rand() < 0.5;
        case 2:
        case 3:
          return randomNumber();
        case 4:
          return randomString();
        case 5:
        case 6:
          return Array.from({ length: Math.floor(rand() * 7) }, () => randomValue(depth + 1));
        default: {
          const o: Record<string, JsonValue> = {};
          for (let i = Math.floor(rand() * 7); i > 0; i--) {
            const key = randomString().replace('\u0000', '');
            if (key !== '__proto__') o[key] = randomValue(depth + 1);
          }
          return o;
        }
      }
    };
    await expectParity(Array.from({ length: 3000 }, () => randomValue(0)));
  });

  it('large documents from the probes agree with what Postgres printed', async () => {
    await expectParity([
      Array<number>(5190).fill(1e300),
      Array<number>(100_000).fill(0),
      Array<JsonValue>(50_000).fill([]),
      { s: 'x'.repeat(1_048_568) },
    ]);
  });
});
