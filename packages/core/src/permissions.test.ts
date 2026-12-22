import { describe, expect, expectTypeOf, it } from 'vitest';

import { ORG_ROLES } from './enums.js';
import type { OrgRole } from './enums.js';
import { ACTIONS, PERMISSIONS, SELF_ACTIONS, can } from './permissions.js';
import type { Action, OrgAction, SelfAction } from './permissions.js';

/**
 * N03 (unit part, M2 spec §4.3, I2). The oracle below is a literal, hand-written table. It never calls `can()` and
 * does not import `PERMISSIONS`: a bug in either would otherwise be copied into the expectation. Roles are listed in
 * the order owner, admin, member, viewer; `ORACLE[action]` is the set of roles that may perform the action.
 */
const ALL: readonly OrgRole[] = ['owner', 'admin', 'member', 'viewer'];
const OWNER_ADMIN: readonly OrgRole[] = ['owner', 'admin'];
const WRITERS: readonly OrgRole[] = ['owner', 'admin', 'member'];

const ORACLE: Readonly<Record<string, readonly OrgRole[]>> = {
  // self-scoped: no org role holds them (spec §4.3 "org:create has no org role"; me:read is amendment A1)
  'org:create': [],
  'me:read': [],
  'org:read': ALL,
  'org:update': OWNER_ADMIN,
  'project:read': ALL,
  'project:create': OWNER_ADMIN,
  'project:update': OWNER_ADMIN,
  'member:read': ALL,
  'member:role_change': OWNER_ADMIN,
  'member:remove': OWNER_ADMIN,
  'member:leave': ALL,
  'member:invite': OWNER_ADMIN,
  'invitation:revoke': OWNER_ADMIN,
  'audit:read': OWNER_ADMIN,
  'dataset:read': ALL,
  'dataset:write': WRITERS,
  'agent:read': ALL,
  'agent:write': WRITERS,
  'run:read': ALL,
  'run:create': WRITERS,
  'run:cancel': WRITERS,
  'token:create': OWNER_ADMIN,
  'token:read': OWNER_ADMIN,
  'token:revoke': OWNER_ADMIN,
};

describe('permission matrix against a hand-written oracle (N03, unit)', () => {
  it('totality: the oracle and ACTIONS name exactly the same actions', () => {
    expect([...ACTIONS].sort()).toEqual(Object.keys(ORACLE).sort());
    expect(new Set(ACTIONS).size).toBe(ACTIONS.length);
  });

  it('is not vacuous: the oracle denies something and allows something', () => {
    const cells = ACTIONS.flatMap((a) => ALL.map((r) => ORACLE[a]?.includes(r) ?? false));
    expect(cells.some(Boolean)).toBe(true);
    expect(cells.some((c) => !c)).toBe(true);
  });

  it.each(ACTIONS)('%s: can() agrees with the oracle for every role', (action) => {
    for (const role of ALL) {
      expect(can(role, action), `${role} x ${action}`).toBe(ORACLE[action]?.includes(role));
    }
  });

  it.each(ACTIONS)('%s: PERMISSIONS lists exactly the oracle roles', (action) => {
    expect([...PERMISSIONS[action]].sort()).toEqual([...(ORACLE[action] ?? [])].sort());
  });

  it('ALL in the oracle is the role enum (a new role must be added to the oracle on purpose)', () => {
    expect([...ALL].sort()).toEqual([...ORG_ROLES].sort());
  });

  it('self-scoped actions are denied to every org role', () => {
    for (const action of SELF_ACTIONS)
      for (const role of ALL) expect(can(role, action)).toBe(false);
  });

  it('deny by default at runtime: an unknown action, or a prototype key, is denied to every role', () => {
    for (const role of ALL) {
      for (const bogus of [
        'nope:nope',
        '',
        '__proto__',
        'constructor',
        'toString',
        'hasOwnProperty',
      ]) {
        expect(can(role, bogus as Action), `${role} x ${JSON.stringify(bogus)}`).toBe(false);
      }
    }
  });

  it('an unknown role is denied every action', () => {
    for (const action of ACTIONS) expect(can('superuser' as OrgRole, action)).toBe(false);
  });

  it('viewer holds no write action (read-only status, spec §4.5)', () => {
    for (const action of ACTIONS) {
      if (!action.endsWith(':read') && action !== 'member:leave') {
        expect(can('viewer', action), action).toBe(false);
      }
    }
  });
});

describe('types', () => {
  it('PERMISSIONS has a row for every Action (the compiler enforces totality)', () => {
    expectTypeOf(PERMISSIONS).toEqualTypeOf<Readonly<Record<Action, readonly OrgRole[]>>>();
  });

  it('OrgAction excludes exactly the self-scoped actions', () => {
    expectTypeOf<Exclude<Action, OrgAction>>().toEqualTypeOf<SelfAction>();
    expectTypeOf<SelfAction>().toEqualTypeOf<'org:create' | 'me:read'>();
  });
});
