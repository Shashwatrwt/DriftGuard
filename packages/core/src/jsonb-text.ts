import type { JsonValue } from './json.js';

/** Bytes of a JSON string literal (with quotes) as PostgreSQL's `escape_json` prints it: UTF-8, `\"` `\\` `\b` `\f` `\n` `\r` `\t` as two bytes, other controls below 0x20 as `\u00XX`. */
function stringBytes(s: string): number {
  let bytes = 2;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20) {
      // \b \f \n \r \t have short escapes; every other control character is \u00XX
      bytes += c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 2 : 6;
    } else if (c === 0x22 || c === 0x5c) {
      bytes += 2;
    } else if (c < 0x80) {
      bytes += 1;
    } else if (c < 0x800) {
      bytes += 2;
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4; // a surrogate pair is one astral code point
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

const NUMBER_FORM = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/;

/**
 * Bytes of a finite double as `jsonb::text` prints it. The client sends `JSON.stringify(n)`; jsonb stores it as
 * a `numeric` and prints that in full, never with an exponent: `1e+300` is 301 digits, `5e-324` is
 * `0.` + 323 zeros + `5` (326 bytes). Result = sign + integer digits + (scale > 0 ? 1 + scale : 0), where the
 * display scale is `max(0, fractionDigits - exponent)` (numeric_in) and the integer part has `digits + exponent`
 * digits, at least one.
 */
function numberBytes(n: number): number {
  if (n === 0) return 1; // also -0: JSON.stringify(-0) is "0"
  const match = NUMBER_FORM.exec(JSON.stringify(n));
  if (match === null) throw new TypeError('jsonbTextBytes: not a finite number');
  const [, sign = '', whole = '', fraction = '', exponentText = '+0'] = match;
  const exponent = Number(exponentText);
  const scale = Math.max(0, fraction.length - exponent);
  const integerDigits = Math.max(1, whole.length + exponent);
  return sign.length + integerDigits + (scale > 0 ? 1 + scale : 0);
}

/**
 * The number of bytes `value::jsonb::text` has in PostgreSQL 17, computed without a database. The size CHECK on
 * `cases.input`, `run_attempts.output` and `results.details` measures exactly this, so the repository boundary
 * uses it to refuse, as a ValidationError, whatever the database would refuse as a CHECK violation. Parity with
 * Postgres is tested against a real server (`jsonb-text-parity.test.ts` in packages/db) on edge cases and on
 * random documents.
 *
 * Layout of the jsonb text form: arrays `[a, b]`, objects `{"k": v, "k2": v2}` (", " between members, ": " after
 * a key), `[]` and `{}` when empty, strings as `stringBytes`, numbers as `numberBytes`.
 *
 * Preconditions: `value` is JSON (plain objects, arrays, strings, finite numbers, booleans, null) with no cycles.
 * Iterative (explicit stack), so any depth is safe; the boundary has already bounded depth and value count.
 */
export function jsonbTextBytes(value: JsonValue): number {
  let total = 0;
  const stack: JsonValue[] = [value];
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    if (item === null) {
      total += 4;
    } else if (typeof item === 'string') {
      total += stringBytes(item);
    } else if (typeof item === 'number') {
      total += numberBytes(item);
    } else if (typeof item === 'boolean') {
      total += item ? 4 : 5;
    } else if (Array.isArray(item)) {
      total += 2 + (item.length > 0 ? 2 * (item.length - 1) : 0);
      for (const child of item) stack.push(child);
    } else {
      const keys = Object.keys(item);
      total += 2 + (keys.length > 0 ? 2 * (keys.length - 1) : 0) + 2 * keys.length; // ", " and ": "
      for (const key of keys) {
        total += stringBytes(key);
        stack.push(item[key] as JsonValue);
      }
    }
  }
  return total;
}
