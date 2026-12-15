import { describe, expect, it } from 'vitest';

import { EmptyManifestError, ValidationError } from '../../src/errors.js';
import {
  ATTEMPT_INSERT_COLUMNS,
  MAX_PLANNED_ATTEMPTS,
  MAX_REPEATS,
  PG_MAX_BIND_PARAMS,
  attemptChunkRows,
} from '../../src/limits.js';
import {
  createRunInputSchema,
  createRunRequestHash,
  plannedAttempts,
} from '../../src/repo/create-run-input.js';
import type { CreateRunInput } from '../../src/repo/types.js';

const id = (n: number): string => `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const base: CreateRunInput = {
  projectId: id(1),
  datasetId: id(2),
  agentVersionId: id(3),
  mode: 'live',
  repeats: 3,
  trigger: 'manual',
  engineVersion: 'engine-1',
};

describe('createRunInputSchema (boundary validation)', () => {
  it('accepts a minimal valid input and the repeats bounds 1 and MAX_REPEATS', () => {
    expect(createRunInputSchema.safeParse(base).success).toBe(true);
    expect(createRunInputSchema.safeParse({ ...base, repeats: 1 }).success).toBe(true);
    expect(createRunInputSchema.safeParse({ ...base, repeats: MAX_REPEATS }).success).toBe(true);
    expect(MAX_REPEATS).toBe(1000);
  });

  it.each<[string, Record<string, unknown>]>([
    ['repeats 0', { repeats: 0 }],
    ['repeats above the limit', { repeats: MAX_REPEATS + 1 }],
    ['fractional repeats', { repeats: 1.5 }],
    ['unknown mode', { mode: 'LIVE' }],
    ['unknown trigger', { trigger: 'webhook' }],
    ['non-uuid project', { projectId: 'nope' }],
    ['empty engine version', { engineVersion: '' }],
    ['empty caseIds', { caseIds: [] }],
    ['duplicate caseIds', { caseIds: [id(9), id(9)] }],
    ['non-uuid caseId', { caseIds: ['x'] }],
    ['negative pr number', { prNumber: -1 }],
    ['empty idempotency key', { idempotencyKey: '' }],
    ['oversized idempotency key', { idempotencyKey: 'k'.repeat(256) }],
    ['unknown field', { status: 'completed' }],
  ])('rejects %s', (_name, patch) => {
    expect(createRunInputSchema.safeParse({ ...base, ...patch }).success).toBe(false);
  });
});

describe('createRunRequestHash (idempotency request_hash)', () => {
  const h = (patch: Partial<CreateRunInput> = {}): string =>
    createRunRequestHash({ ...base, ...patch });

  it('is deterministic and ignores the idempotency key itself', () => {
    expect(h()).toMatch(/^[0-9a-f]{64}$/);
    expect(h({ idempotencyKey: 'a' })).toBe(h({ idempotencyKey: 'b' }));
    expect(h({ idempotencyKey: 'a' })).toBe(h());
  });

  it('treats caseIds as a set', () => {
    expect(h({ caseIds: [id(5), id(4)] })).toBe(h({ caseIds: [id(4), id(5)] }));
  });

  it('treats undefined and null optional fields alike', () => {
    expect(h({ gitSha: null })).toBe(h());
    expect(h({ prNumber: null, createdBy: null })).toBe(h());
  });

  it.each<[string, Partial<CreateRunInput>]>([
    ['repeats', { repeats: 4 }],
    ['mode', { mode: 'replay' }],
    ['trigger', { trigger: 'ci' }],
    ['agent version', { agentVersionId: id(30) }],
    ['dataset', { datasetId: id(20) }],
    ['engine version', { engineVersion: 'engine-2' }],
    ['explicit case set', { caseIds: [id(4)] }],
    ['git sha', { gitSha: 'abc' }],
    ['pr number', { prNumber: 7 }],
  ])('differs when %s differs', (_name, patch) => {
    expect(h(patch)).not.toBe(h());
  });
});

describe('plannedAttempts', () => {
  it('is cases x repeats', () => {
    expect(plannedAttempts(3, 4)).toBe(12);
    expect(plannedAttempts(1, 1)).toBe(1);
  });
  it('allows exactly MAX_PLANNED_ATTEMPTS and rejects one more case', () => {
    expect(plannedAttempts(MAX_PLANNED_ATTEMPTS / MAX_REPEATS, MAX_REPEATS)).toBe(
      MAX_PLANNED_ATTEMPTS,
    );
    expect(() => plannedAttempts(MAX_PLANNED_ATTEMPTS / MAX_REPEATS + 1, MAX_REPEATS)).toThrow(
      ValidationError,
    );
  });
  it('rejects an empty case set', () => {
    expect(() => plannedAttempts(0, 3)).toThrow(EmptyManifestError);
  });
});

describe('attempt insert chunking (bind-parameter budget)', () => {
  it('follows the documented protocol limit and the six bound columns', () => {
    expect(PG_MAX_BIND_PARAMS).toBe(65_535);
    expect(ATTEMPT_INSERT_COLUMNS).toBe(6);
  });
  it('derives rows per INSERT from columns per row, using at most half the limit', () => {
    const rows = attemptChunkRows();
    expect(rows).toBe(Math.floor(PG_MAX_BIND_PARAMS / 2 / ATTEMPT_INSERT_COLUMNS));
    expect(rows * ATTEMPT_INSERT_COLUMNS).toBeLessThanOrEqual(PG_MAX_BIND_PARAMS / 2);
    expect(rows).toBeGreaterThan(1000);
  });
});
