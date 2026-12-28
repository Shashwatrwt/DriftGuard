import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  activeOwnerCountByUrl,
  readSessionCreatedAtByUrl,
  seedMemberByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { openOrgFactory, provisionOrg } from '../support/actors.js';
import type { OrgFactory, ProvisionedActor } from '../support/actors.js';
import { leaveOrg, outcomeOf, patchRole, removeMember } from '../support/members-http.js';
import type { HttpResult } from '../support/http.js';
import { recordProbe } from '../support/probe-log.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';
import { signedInUser } from '../support/users.js';
import type { TestUser } from '../support/users.js';

/**
 * N06, concurrent last-owner race over HTTP. SUPPLEMENTARY, CAN PASS BY LUCK: one Node process and one database cannot
 * show lock contention from the client side, so a green run here is weak evidence. The proof that the org-row lock and
 * the recount close the race is `member-concurrency.test.ts` (M2c-2, forced schedules in the DB layer).
 *
 * Three schedules x 20 rounds, each round in its own org with two owners (A and B), both requests fired together. The
 * oracle is a serial model written by hand: exactly one request wins; the loser's status AND code follow from the state
 * the winner left behind. At least one active owner remains after every round.
 */
const ROUNDS = 20;
let stack: Stack;
let factory: OrgFactory;
let a: ProvisionedActor;
let b: TestUser;
const next = addressBook(38);

beforeAll(async () => {
  stack = await openStack();
  factory = openOrgFactory(stack);
  ({ owner: a } = await provisionOrg(stack, factory, next(), 'n06-seed'));
  b = await signedInUser(stack, next());
});
afterAll(async () => {
  await factory.close();
  await stack.close();
});

interface Schedule {
  readonly name: string;
  readonly loser: string;
  send(orgId: string, who: 'a' | 'b'): Promise<HttpResult>;
}

const other = (who: 'a' | 'b'): ProvisionedActor | TestUser => (who === 'a' ? b : a);
const self = (who: 'a' | 'b'): ProvisionedActor | TestUser => (who === 'a' ? a : b);

const SCHEDULES: readonly Schedule[] = [
  {
    name: 'cross-demote (each demotes the other to admin)',
    // after the winner demoted the loser, the loser is an admin: an admin may not change an owner (R2/R3)
    loser: '403 forbidden',
    send: (orgId, who) => patchRole(stack, self(who), orgId, other(who).userId, 'admin'),
  },
  {
    name: 'cross-remove (each removes the other)',
    // after the winner removed the loser, the loser is no longer a member: the org does not exist for them
    loser: '404 not_found',
    send: (orgId, who) => removeMember(stack, self(who), orgId, other(who).userId),
  },
  {
    name: 'leave x leave',
    // the winner left; the loser is now the last owner
    loser: '409 last_owner',
    send: (orgId, who) => leaveOrg(stack, self(who), orgId),
  },
];

describe('N06 (supplementary; the proof is member-concurrency.test.ts)', () => {
  for (const schedule of SCHEDULES) {
    it(`${schedule.name}: ${String(ROUNDS)} rounds, exactly one 200, the loser as the serial model says, an owner remains`, async () => {
      const histogram: Record<string, number> = {};
      for (let round = 0; round < ROUNDS; round += 1) {
        const orgId = await factory.create(a.userId, 'n06');
        await seedMemberByUrl(stack.db.ownerUrl, orgId, b.userId, 'owner');
        expect(await activeOwnerCountByUrl(stack.db.ownerUrl, orgId)).toBe(2);
        // a stale session would also answer 403 for a demotion: both sessions must be young, or the loser's code proves nothing
        for (const userId of [a.userId, b.userId]) {
          for (const created of await readSessionCreatedAtByUrl(stack.db.ownerUrl, userId)) {
            expect(Date.now() - created.getTime()).toBeLessThan(10 * 60 * 1000);
          }
        }

        const [fromA, fromB] = await Promise.all([
          schedule.send(orgId, 'a'),
          schedule.send(orgId, 'b'),
        ]);
        const outcomes = [outcomeOf(fromA), outcomeOf(fromB)];
        const winners = outcomes.filter((o) => o === '200 -');
        expect(winners, `round ${String(round)}: ${outcomes.join(' | ')}`).toHaveLength(1);
        const loser = outcomes.find((o) => o !== '200 -');
        expect(loser, `round ${String(round)}`).toBe(schedule.loser);
        histogram[loser ?? '?'] = (histogram[loser ?? '?'] ?? 0) + 1;
        expect(
          await activeOwnerCountByUrl(stack.db.ownerUrl, orgId),
          `round ${String(round)}: owners left`,
        ).toBeGreaterThanOrEqual(1);
      }
      recordProbe('N06', { schedule: schedule.name, rounds: ROUNDS, loserOutcomes: histogram });
    }, 120_000);
  }
});
