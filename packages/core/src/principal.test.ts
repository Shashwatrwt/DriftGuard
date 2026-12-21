import { describe, expect, expectTypeOf, it } from 'vitest';

import { actorOf } from './principal.js';
import type { Principal } from './principal.js';

/** N20 (M2 spec §8): a Principal identifies a caller; it carries no authorisation state. */
describe('Principal', () => {
  it('has no role, org or membership field (types)', () => {
    type Keys = keyof Principal;
    expectTypeOf<
      Extract<Keys, 'role' | 'roles' | 'orgId' | 'org' | 'membership' | 'memberships'>
    >().toEqualTypeOf<never>();
    expectTypeOf<Keys>().toEqualTypeOf<
      'kind' | 'userId' | 'sessionId' | 'emailVerified' | 'sessionCreatedAt'
    >();
  });

  it('is discriminated by `kind`, so a switch over it can be exhaustive', () => {
    expectTypeOf<Principal['kind']>().toEqualTypeOf<'user'>();
  });

  it('actorOf renders the actor string user:<id>', () => {
    const principal: Principal = {
      kind: 'user',
      userId: '0190f3c2-7b1e-7000-8000-000000000001',
      sessionId: 's',
      emailVerified: true,
      sessionCreatedAt: new Date(0),
    };
    expect(actorOf(principal)).toBe('user:0190f3c2-7b1e-7000-8000-000000000001');
  });
});
