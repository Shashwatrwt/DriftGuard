import { describe, expect, it } from 'vitest';

import { createDatabase } from '../../src/index.js';
import {
  DEFAULT_MEMBER_LOCK_TIMEOUT_MS,
  MAX_MEMBER_LOCK_TIMEOUT_MS,
  MIN_MEMBER_LOCK_TIMEOUT_MS,
} from '../../src/limits.js';

/**
 * M2c-2 (plan §6): the lock timeout is a door option, validated when the database is created, not when the first member
 * mutation fails. `createDatabase` opens no connection until a query runs, so these need no server.
 */
const URL = 'postgres://nobody:placeholder@127.0.0.1:1/none';

describe('createDatabase memberLockTimeoutMs', () => {
  it('the default and the bounds are the decided parameters', () => {
    expect(DEFAULT_MEMBER_LOCK_TIMEOUT_MS).toBe(3000);
    expect(MIN_MEMBER_LOCK_TIMEOUT_MS).toBe(1);
    expect(MAX_MEMBER_LOCK_TIMEOUT_MS).toBe(60_000);
  });

  it.each([0, -1, 1.5, 60_001, Number.NaN, Number.POSITIVE_INFINITY, '3000', null])(
    'rejects %s with a TypeError',
    (value) => {
      expect(() =>
        createDatabase(URL, { memberLockTimeoutMs: value as unknown as number }),
      ).toThrow(TypeError);
    },
  );

  it.each([undefined, 1, 400, 3000, 15_000, 60_000])('accepts %s', async (value) => {
    const database = createDatabase(URL, { memberLockTimeoutMs: value });
    await database.close();
  });
});
