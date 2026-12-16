/**
 * Pure helpers for reproducible data: a seeded PRNG and UUIDv7 in TypeScript, plus the same layout as a SQL
 * expression so the database can mint ids inside INSERT ... SELECT (the seeder never ships rows from Node).
 */

/** mulberry32: small, fast, deterministic. Not for security. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hex = (n: number, width: number): string => n.toString(16).padStart(width, '0');

/** UUIDv7 layout: 48-bit unix ms, version 7, 12 random bits, variant 10, 62 random bits. Deterministic in `rng`. */
export function uuidv7From(rng: () => number, tsMs: number): string {
  const r = (bits: number): number => Math.floor(rng() * 2 ** bits);
  const ts = hex(tsMs, 12);
  const variant = 0x8 | r(2);
  return (
    `${ts.slice(0, 8)}-${ts.slice(8, 12)}-7${hex(r(12), 3)}-` +
    `${hex(variant, 1)}${hex(r(12), 3)}-${hex(r(24), 6)}${hex(r(24), 6)}`
  );
}

/**
 * The same layout in SQL. `tsMsSql` is a bigint expression (unix milliseconds) and `keySql` a text expression;
 * all random bits come from md5(keySql), so the id is a pure function of the key (reproducible, unique per key).
 * Requires only built-ins: usable as the app role.
 */
export function sqlUuidV7(tsMsSql: string, keySql: string): string {
  const h = `md5(${keySql})`;
  return (
    `(lpad(to_hex((${tsMsSql})::bigint), 12, '0') || '7' || substr(${h}, 1, 3) ||` +
    ` substr('89ab', 1 + (('x' || substr(${h}, 4, 1))::bit(4)::int % 4), 1) || substr(${h}, 5, 3) ||` +
    ` substr(${h}, 9, 12))::uuid`
  );
}

/** A uniform number in [0, 1) from 7 hex characters (28 bits, always non-negative) of a md5 text expression. */
export function sqlUnit(md5Sql: string, slot: number): string {
  if (!Number.isInteger(slot) || slot < 0 || slot > 3) throw new RangeError('slot must be 0..3');
  return `((('x' || substr(${md5Sql}, ${String(1 + 7 * slot)}, 7))::bit(28)::int) / 268435456.0)`;
}
