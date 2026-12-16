import { describe, expect, it } from 'vitest';

import { cleanText, isCleanText } from './text.js';

/**
 * Probed against Postgres 17 (M1b-2a): NUL is rejected in text (22021) and jsonb (22P05); a lone surrogate is
 * rejected in jsonb (22P02) and SILENTLY replaced by U+FFFD in text, which would make a stored value differ
 * from the value that was hashed. So both are refused at the boundary.
 */
describe('isCleanText', () => {
  it.each([
    ['empty string', ''],
    ['ascii', 'hello'],
    ['SQL metacharacters', "'; DROP TABLE cases; --"],
    ['a backslash-u sequence written as text (not a NUL)', String.raw`\u0000`],
    ['BMP non-ASCII', 'héllo ☃'],
    ['an astral character (a valid surrogate pair)', 'a\u{1F600}b'],
    ['U+FFFD itself', 'a�b'],
  ])('accepts %s', (_name, value) => {
    expect(isCleanText(value)).toBe(true);
  });

  it.each([
    ['NUL', 'a\u0000b'],
    ['NUL alone', '\u0000'],
    ['a lone high surrogate', 'a\uD800b'],
    ['a lone low surrogate', 'a\uDC00b'],
    ['a high surrogate at the end', 'abc\uD83D'],
    ['reversed surrogates', '\uDE00\uD83D'],
  ])('rejects %s', (_name, value) => {
    expect(isCleanText(value)).toBe(false);
  });
});

describe('cleanText (Zod)', () => {
  it('parses a clean string and keeps chaining (min/max) working', () => {
    expect(cleanText.min(1).max(5).parse('abc')).toBe('abc');
    expect(cleanText.min(1).safeParse('').success).toBe(false);
  });

  it('rejects NUL and lone surrogates without echoing the value', () => {
    for (const bad of ['a\u0000b', 'a\uD800b']) {
      const r = cleanText.safeParse(bad);
      expect(r.success).toBe(false);
      expect(JSON.stringify(r.error?.issues)).not.toContain('\u0000');
    }
  });
});
