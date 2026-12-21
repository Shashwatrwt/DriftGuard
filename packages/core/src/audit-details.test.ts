import { describe, expect, it } from 'vitest';

import { AUDIT_DETAILS } from './audit-details.js';
import { AUDIT_ACTIONS, ORG_ROLES } from './enums.js';

const USER = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('AUDIT_ACTIONS and ORG_ROLES', () => {
  it('have unique values', () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    expect(new Set(ORG_ROLES).size).toBe(ORG_ROLES.length);
  });

  it('are the four roles of spec §3.3 and the two actions M2b-1 emits', () => {
    expect([...ORG_ROLES]).toEqual(['owner', 'admin', 'member', 'viewer']);
    expect([...AUDIT_ACTIONS]).toEqual(['org.created', 'member.added']);
  });
});

describe('AUDIT_DETAILS', () => {
  it('has a schema for every action and no other key', () => {
    expect(Object.keys(AUDIT_DETAILS).sort()).toEqual([...AUDIT_ACTIONS].sort());
  });

  it('accepts the documented shapes', () => {
    expect(AUDIT_DETAILS['org.created'].parse({ slug: 'acme' })).toEqual({ slug: 'acme' });
    const added = { userId: USER, role: 'owner', via: 'org_creation' };
    expect(AUDIT_DETAILS['member.added'].parse(added)).toEqual(added);
  });

  it('rejects an email or any other extra key (ids and role names only)', () => {
    expect(
      AUDIT_DETAILS['org.created'].safeParse({ slug: 'acme', email: 'a@b.test' }).success,
    ).toBe(false);
    expect(
      AUDIT_DETAILS['member.added'].safeParse({
        userId: USER,
        role: 'owner',
        via: 'org_creation',
        email: 'a@b.test',
      }).success,
    ).toBe(false);
  });

  it('rejects a bad uuid, an unknown role and an unknown via', () => {
    const ok = { userId: USER, role: 'owner', via: 'org_creation' };
    expect(AUDIT_DETAILS['member.added'].safeParse({ ...ok, userId: 'nope' }).success).toBe(false);
    expect(AUDIT_DETAILS['member.added'].safeParse({ ...ok, role: 'root' }).success).toBe(false);
    expect(AUDIT_DETAILS['member.added'].safeParse({ ...ok, via: 'invitation' }).success).toBe(
      false,
    );
    expect(AUDIT_DETAILS['org.created'].safeParse({ slug: '' }).success).toBe(false);
  });
});
