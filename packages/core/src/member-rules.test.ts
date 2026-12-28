import { describe, expect, it } from 'vitest';

import { ORG_ROLES } from './enums.js';
import type { OrgRole } from './enums.js';
import {
  EMAIL_VISIBLE_ROLES,
  OWNER_REVOKE_GRANT_FRESH_WINDOW_MS,
  SESSION_FUTURE_SKEW_MS,
  checkRemoval,
  checkRoleChange,
  isFreshSession,
} from './member-rules.js';
import { PERMISSIONS } from './permissions.js';

/**
 * M2c-2 spec §4.4 plus the owner decisions of 2026-12-28 (reauth also for revoking an owner; remove-self is refused).
 * The expectation grids below are HAND-WRITTEN from the rule table and never call the module under test to build an
 * expectation. Code: O = ok whether the session is fresh or stale; R = ok when fresh, `reauth_required` when stale;
 * F = forbidden whatever the session. R2/R3 (forbidden) are evaluated before R4 (reauth), so an F row never becomes R.
 */
const COLUMNS: readonly OrgRole[] = ['owner', 'admin', 'member', 'viewer'];

/** ROLE_CHANGE[actor][target] is a string over the new roles in COLUMNS order (owner, admin, member, viewer). */
const ROLE_CHANGE: Record<OrgRole, Record<OrgRole, string>> = {
  owner: { owner: 'RRRR', admin: 'ROOO', member: 'ROOO', viewer: 'ROOO' },
  admin: { owner: 'FFFF', admin: 'FFFF', member: 'FFOO', viewer: 'FFOO' },
  member: { owner: 'FFFF', admin: 'FFFF', member: 'FFFF', viewer: 'FFFF' },
  viewer: { owner: 'FFFF', admin: 'FFFF', member: 'FFFF', viewer: 'FFFF' },
};

/** REMOVAL[actor] is a string over the TARGET roles in COLUMNS order. */
const REMOVAL: Record<OrgRole, string> = {
  owner: 'ROOO',
  admin: 'FFOO',
  member: 'FFFF',
  viewer: 'FFFF',
};

const expectedFor = (code: string | undefined, fresh: boolean): string => {
  if (code === 'O') return 'ok';
  if (code === 'R') return fresh ? 'ok' : 'reauth_required';
  if (code === 'F') return 'forbidden';
  throw new Error(`bad grid code ${String(code)}`);
};

describe('checkRoleChange against the hand-written grid (R0-R4)', () => {
  const seen = new Set<string>();
  for (const actor of COLUMNS) {
    for (const target of COLUMNS) {
      COLUMNS.forEach((to, i) => {
        for (const fresh of [true, false]) {
          it(`${actor} changes ${target} -> ${to}, ${fresh ? 'fresh' : 'stale'} session`, () => {
            const want = expectedFor(ROLE_CHANGE[actor][target][i], fresh);
            seen.add(want);
            expect(checkRoleChange({ actor, target, to, self: false, fresh })).toBe(want);
          });
        }
      });
    }
  }

  it('R0: nobody changes their own role, whatever the roles and the session', () => {
    for (const actor of COLUMNS) {
      for (const to of COLUMNS) {
        for (const fresh of [true, false]) {
          expect(checkRoleChange({ actor, target: actor, to, self: true, fresh })).toBe(
            'forbidden',
          );
        }
      }
    }
  });

  it('the grid is not vacuous: every outcome occurs', () => {
    expect(seen).toEqual(new Set(['ok', 'forbidden', 'reauth_required']));
  });
});

describe('checkRemoval against the hand-written grid', () => {
  for (const actor of COLUMNS) {
    COLUMNS.forEach((target, i) => {
      for (const fresh of [true, false]) {
        it(`${actor} removes ${target}, ${fresh ? 'fresh' : 'stale'} session`, () => {
          expect(checkRemoval({ actor, target, self: false, fresh })).toBe(
            expectedFor(REMOVAL[actor][i], fresh),
          );
        });
      }
    });
  }

  it('remove-self is refused for every role (owner decision: exiting is leave)', () => {
    for (const actor of COLUMNS) {
      for (const fresh of [true, false]) {
        expect(checkRemoval({ actor, target: actor, self: true, fresh })).toBe('forbidden');
      }
    }
  });
});

describe('isFreshSession fails closed (owner decision: 60 s future skew, 15 min window)', () => {
  const now = new Date('2026-12-29T12:00:00.000Z');
  const at = (offsetMs: number): Date => new Date(now.getTime() + offsetMs);

  it('the design parameters are the decided ones', () => {
    expect(OWNER_REVOKE_GRANT_FRESH_WINDOW_MS).toBe(15 * 60 * 1000);
    expect(SESSION_FUTURE_SKEW_MS).toBe(60 * 1000);
  });

  it.each([
    ['age 0', 0, true],
    ['14:59.999 old', -(15 * 60 * 1000 - 1), true],
    ['15:00.000 old (inclusive)', -(15 * 60 * 1000), true],
    ['15:00.001 old', -(15 * 60 * 1000 + 1), false],
    ['1 day old', -24 * 60 * 60 * 1000, false],
    ['60.000 s in the future (inclusive)', 60 * 1000, true],
    ['60.001 s in the future', 60 * 1000 + 1, false],
    ['1 hour in the future', 60 * 60 * 1000, false],
  ])('%s', (_label, offset, fresh) => {
    expect(isFreshSession(at(offset), now)).toBe(fresh);
  });

  it('an invalid date is stale', () => {
    expect(isFreshSession(new Date(Number.NaN), now)).toBe(false);
    expect(isFreshSession(at(0), new Date(Number.NaN))).toBe(false);
  });

  it('options override the window and the skew; skew 0 makes any future date stale', () => {
    expect(isFreshSession(at(1), now, { futureSkewMs: 0 })).toBe(false);
    expect(isFreshSession(at(0), now, { futureSkewMs: 0 })).toBe(true);
    expect(isFreshSession(at(-1001), now, { windowMs: 1000 })).toBe(false);
    expect(isFreshSession(at(-1000), now, { windowMs: 1000 })).toBe(true);
  });
});

describe('EMAIL_VISIBLE_ROLES (owner decision: owner and admin see emails)', () => {
  it('is literally owner and admin', () => {
    expect([...EMAIL_VISIBLE_ROLES].sort()).toEqual(['admin', 'owner']);
  });

  it('equals the roles holding member:role_change, so a matrix change forces a decision here', () => {
    const holders = ORG_ROLES.filter((role) => PERMISSIONS['member:role_change'].includes(role));
    expect([...EMAIL_VISIBLE_ROLES].sort()).toEqual([...holders].sort());
  });
});
