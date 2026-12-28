import { describe, expect, it } from 'vitest';

import { AUDIT_DETAILS } from './audit-details.js';
import { AUDIT_ACTIONS, ORG_ROLES } from './enums.js';

const USER = '0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

describe('AUDIT_ACTIONS and ORG_ROLES', () => {
  it('have unique values', () => {
    expect(new Set(AUDIT_ACTIONS).size).toBe(AUDIT_ACTIONS.length);
    expect(new Set(ORG_ROLES).size).toBe(ORG_ROLES.length);
  });

  it('are the four roles of spec §3.3 and the eight actions M2b-1, M2c-1 and M2c-2 emit', () => {
    expect([...ORG_ROLES]).toEqual(['owner', 'admin', 'member', 'viewer']);
    expect([...AUDIT_ACTIONS]).toEqual([
      'org.created',
      'member.added',
      'org.updated',
      'project.created',
      'project.updated',
      'member.role_changed',
      'member.removed',
      'member.left',
    ]);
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

describe('AUDIT_DETAILS of the M2c-1 actions: field names and flags only, never values', () => {
  it('org.updated names the changed field', () => {
    expect(AUDIT_DETAILS['org.updated'].parse({ fields: ['name'] })).toEqual({ fields: ['name'] });
    for (const bad of [
      {},
      { fields: [] },
      { fields: ['slug'] },
      { fields: ['name'], name: 'Acme' },
      { fields: ['name', 'name'] },
    ]) {
      expect(AUDIT_DETAILS['org.updated'].safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('project.created carries the slug and nothing else', () => {
    expect(AUDIT_DETAILS['project.created'].parse({ slug: 'p1' })).toEqual({ slug: 'p1' });
    for (const bad of [
      {},
      { slug: '' },
      { slug: 'p1', name: 'P' },
      { slug: 'p1', gatePolicy: {} },
    ]) {
      expect(AUDIT_DETAILS['project.created'].safeParse(bad).success, JSON.stringify(bad)).toBe(
        false,
      );
    }
  });

  it('project.updated names the changed fields and, for an archive change, its direction', () => {
    const schema = AUDIT_DETAILS['project.updated'];
    expect(schema.parse({ fields: ['name', 'gatePolicy'] })).toEqual({
      fields: ['name', 'gatePolicy'],
    });
    expect(schema.parse({ fields: ['archived'], archived: true })).toEqual({
      fields: ['archived'],
      archived: true,
    });
    for (const bad of [
      {},
      { fields: [] },
      { fields: ['slug'] },
      { fields: ['name'], value: 'x' },
      { fields: ['archived'], archived: 'yes' },
      { fields: ['archived'] },
      { fields: ['name'], archived: true },
    ]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('AUDIT_DETAILS of the M2c-2 member actions: ids and role names only', () => {
  it('member.role_changed carries the user and the two roles, which must differ', () => {
    const schema = AUDIT_DETAILS['member.role_changed'];
    const ok = { userId: USER, from: 'member', to: 'admin' };
    expect(schema.parse(ok)).toEqual(ok);
    for (const bad of [
      {},
      { userId: USER, from: 'member' },
      { userId: USER, from: 'member', to: 'member' },
      { userId: 'nope', from: 'member', to: 'admin' },
      { userId: USER, from: 'member', to: 'root' },
      { ...ok, email: 'a@b.test' },
      { ...ok, name: 'Ada' },
    ]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it.each(['member.removed', 'member.left'] as const)(
    '%s carries the user and the role',
    (action) => {
      const schema = AUDIT_DETAILS[action];
      const ok = { userId: USER, role: 'viewer' };
      expect(schema.parse(ok)).toEqual(ok);
      for (const bad of [
        {},
        { userId: USER },
        { role: 'viewer' },
        { userId: 'nope', role: 'viewer' },
        { userId: USER, role: 'root' },
        { ...ok, email: 'a@b.test' },
        { ...ok, name: 'Ada' },
      ]) {
        expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
      }
    },
  );
});
