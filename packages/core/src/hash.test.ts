import { describe, expect, it } from 'vitest';

import { caseContentHash, configHash, sha256Hex, suiteHash } from './hash.js';
import type { CaseContent } from './hash.js';

const base: CaseContent = {
  input: { q: 'hi' },
  expected: null,
  checks: [],
  gateMode: 'statistical',
  tags: [],
};

describe('sha256Hex', () => {
  it('matches the FIPS 180 test vector for "abc"', () => {
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('caseContentHash', () => {
  it('matches a golden value computed outside this code with `printf ... | sha256sum`', () => {
    // sha256 of {"checks":[],"expected":null,"gate_mode":"statistical","input":{"q":"hi"},"tags":[]}
    expect(caseContentHash(base)).toBe(
      '9d0af9970dc352d2f16a0c99bed0756513e09c94aa4b35386b97caf9877ee329',
    );
  });

  it('is deterministic and independent of object key order', () => {
    const reordered: CaseContent = {
      tags: [],
      gateMode: 'statistical',
      checks: [],
      expected: null,
      input: { q: 'hi' },
    };
    expect(caseContentHash(base)).toBe(caseContentHash(reordered));
    expect(caseContentHash({ ...base, input: { a: 1, b: 2 } })).toBe(
      caseContentHash({ ...base, input: { b: 2, a: 1 } }),
    );
  });

  it('treats an absent expected like null', () => {
    const withoutExpected: CaseContent = { ...base };
    delete withoutExpected.expected;
    expect(caseContentHash(withoutExpected)).toBe(caseContentHash(base));
  });

  it.each<[string, Partial<CaseContent>]>([
    ['input', { input: { q: 'ho' } }],
    ['expected', { expected: { a: 1 } }],
    ['checks', { checks: [{ name: 'exact', kind: 'exact_match', params: {} }] }],
    ['gate_mode', { gateMode: 'hard' }],
    ['tags', { tags: ['security'] }],
  ])('changing %s changes the hash', (_field, patch) => {
    expect(caseContentHash({ ...base, ...patch })).not.toBe(caseContentHash(base));
  });

  it('treats tags as a set: order and duplicates do not matter', () => {
    expect(caseContentHash({ ...base, tags: ['b', 'a', 'a'] })).toBe(
      caseContentHash({ ...base, tags: ['a', 'b'] }),
    );
  });

  it('keeps check order significant', () => {
    const c1 = { name: 'a', kind: 'k', params: {} };
    const c2 = { name: 'b', kind: 'k', params: {} };
    expect(caseContentHash({ ...base, checks: [c1, c2] })).not.toBe(
      caseContentHash({ ...base, checks: [c2, c1] }),
    );
  });
});

describe('configHash', () => {
  it('is key-order independent and content sensitive', () => {
    expect(configHash({ model: 'm', prompt: 'p' })).toBe(configHash({ prompt: 'p', model: 'm' }));
    expect(configHash({ model: 'm', prompt: 'p' })).not.toBe(
      configHash({ model: 'm', prompt: 'q' }),
    );
  });
});

describe('suiteHash', () => {
  const A = '00000000-0000-7000-8000-000000000001';
  const B = '00000000-0000-7000-8000-000000000002';
  const pairs = [
    { caseId: A, contentHash: 'ha' },
    { caseId: B, contentHash: 'hb' },
  ];

  it('matches a golden value computed outside this code with `printf ... | sha256sum`', () => {
    // sha256 of [["...0001","ha"],["...0002","hb"]]
    expect(suiteHash(pairs)).toBe(
      'b8b0845ce3896d053d4e9d3fad450e1279b9b8bff6a90f1cd36347c103240fa8',
    );
  });

  it('is deterministic', () => {
    expect(suiteHash(pairs)).toBe(suiteHash([...pairs]));
  });

  it('does not depend on the order the pairs are given in', () => {
    expect(suiteHash([...pairs].reverse())).toBe(suiteHash(pairs));
  });

  it('changes when a case content hash changes (content-bound, spec §3.3)', () => {
    const changed = [
      { caseId: A, contentHash: 'ha' },
      { caseId: B, contentHash: 'hb2' },
    ];
    expect(suiteHash(changed)).not.toBe(suiteHash(pairs));
  });

  it('changes when the set of cases changes', () => {
    expect(suiteHash([{ caseId: A, contentHash: 'ha' }])).not.toBe(suiteHash(pairs));
    expect(
      suiteHash([...pairs, { caseId: '00000000-0000-7000-8000-000000000003', contentHash: 'hc' }]),
    ).not.toBe(suiteHash(pairs));
  });

  it('is bound to which case holds which hash (swapping hashes changes it)', () => {
    const swapped = [
      { caseId: A, contentHash: 'hb' },
      { caseId: B, contentHash: 'ha' },
    ];
    expect(suiteHash(swapped)).not.toBe(suiteHash(pairs));
  });

  it('rejects an empty manifest and duplicate case ids', () => {
    expect(() => suiteHash([])).toThrow(RangeError);
    const dup = { caseId: A, contentHash: 'ha' };
    expect(() => suiteHash([dup, dup])).toThrow(RangeError);
  });
});
