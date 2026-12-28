import { AUDIT_DETAILS } from '@driftguard/core';
import type { OrgAction, OrgRole } from '@driftguard/core';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  ConflictError,
  ForbiddenError,
  LastOwnerError,
  NotFoundError,
  OrgBusyError,
  createDatabase,
} from '../../src/index.js';
import type { Database, MemberRepos } from '../../src/index.js';
import { withMember } from '../../src/tenant/with-member.js';
import { Gate, createTestDatabase, newId, seedMember, seedUser } from '../harness/index.js';
import type { Pause, TestDb } from '../harness/index.js';

/**
 * M2c-2: the last-owner invariant under concurrency (M2 spec §4.4, N05, N06, N24; plan §10). NOT a race that is hoped
 * for: every schedule below is FORCED. Each transaction runs on its own one-connection `Gate` pool and is parked after
 * it has read its own role (so it acts on a view that the transactions committing before it will make stale), then the
 * test lets them through one at a time, in a chosen commit order, and ASSERTS that the later one is blocked by the
 * earlier one (`pg_blocking_pids`, owner role) before the earlier one commits.
 *
 * What is asserted per schedule:
 *   - the TRACE (the order in which the script observed the events) equals a hand-written expectation;
 *   - the status of every transaction equals the HAND-WRITTEN SERIAL MODEL applied in commit order (correctness here
 *     means: equivalent to some serial order; the model is a plain function in this file, never the repository);
 *   - the safety property on its own: at least one active owner remains;
 *   - the final roles equal the model's state.
 *
 * Without the lock, the "blocked by" assertion fails by name ("<B> was not blocked by <A>") and the final-state
 * assertions show zero owners: that is sabotage S1 (docs/results/m2c2-conc-red-s1-run-01.txt). The uncontrolled stress
 * test at the end is SUPPLEMENTARY and can pass by luck; it is not part of the proof.
 */
const LOCK_TIMEOUT_MS = 15_000; // long on purpose: a parked transaction must never be turned into org_busy by accident
const USERS = ['u1', 'u2', 'u3', 'u4', 'u5', 'u6'] as const;
type Label = (typeof USERS)[number];

let db: TestDb;
let database: Database;
let owner: pg.Pool;
const uid = {} as Record<Label, string>;
const gates: Gate[] = [];

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 8, memberLockTimeoutMs: LOCK_TIMEOUT_MS });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 4 });
  const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  for (const l of USERS) uid[l] = await seedUser(auth, l);
  await auth.end();
});
afterEach(async () => {
  await Promise.all(gates.splice(0).map((g) => g.close()));
});
afterAll(async () => {
  await database.close();
  await owner.end();
  await db.drop();
});

let slug = 0;
async function newOrg(members: readonly (readonly [Label, OrgRole])[]): Promise<string> {
  const orgId = newId();
  slug += 1;
  await owner.query('INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)', [
    orgId,
    `c${String(slug)}`,
    `Concurrency ${String(slug)}`,
  ]);
  for (const [label, role] of members) await seedMember(owner, orgId, uid[label], role);
  return orgId;
}

async function finalRoles(orgId: string): Promise<Record<string, string>> {
  const { rows } = await owner.query<{ user_id: string; role: string }>(
    'SELECT user_id, role FROM memberships WHERE org_id = $1 AND removed_at IS NULL',
    [orgId],
  );
  const byId = new Map(USERS.map((l) => [uid[l], l]));
  return Object.fromEntries(rows.map((r) => [byId.get(r.user_id) ?? r.user_id, r.role]));
}
const ownersOf = async (orgId: string): Promise<number> =>
  (
    await owner.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM memberships WHERE org_id = $1 AND role = 'owner' AND removed_at IS NULL",
      [orgId],
    )
  ).rows[0]?.n ?? -1;
const auditCount = async (orgId: string): Promise<number> =>
  (
    await owner.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE org_id = $1 AND action LIKE 'member.%'",
      [orgId],
    )
  ).rows[0]?.n ?? -1;

// ---- the operations, and the hand-written serial model ---------------------------------------------------------

type Op =
  | { kind: 'leave'; actor: Label }
  | { kind: 'changeRole'; actor: Label; target: Label; to: OrgRole }
  | { kind: 'remove'; actor: Label; target: Label };

const actionOf = (op: Op): OrgAction =>
  op.kind === 'leave'
    ? 'member:leave'
    : op.kind === 'remove'
      ? 'member:remove'
      : 'member:role_change';

const call = (repos: MemberRepos, op: Op): Promise<unknown> => {
  const sessionCreatedAt = new Date(); // fresh: the freshness rule has its own rows in members-repo.test.ts
  if (op.kind === 'leave') return repos.members.leave();
  if (op.kind === 'remove')
    return repos.members.remove({ userId: uid[op.target], sessionCreatedAt });
  return repos.members.changeRole({ userId: uid[op.target], role: op.to, sessionCreatedAt });
};

async function outcomeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return 'ok';
  } catch (e) {
    if (e instanceof ForbiddenError) return 'forbidden';
    if (e instanceof LastOwnerError) return 'last_owner';
    if (e instanceof NotFoundError) return 'not_found';
    if (e instanceof OrgBusyError) return 'org_busy';
    if (e instanceof ConflictError) return 'conflict';
    throw e;
  }
}

type Model = Map<Label, OrgRole>;
const LOW: readonly OrgRole[] = ['member', 'viewer'];
const modelOwners = (m: Model): number => [...m.values()].filter((r) => r === 'owner').length;

/** The serial semantics of one operation on the model state (fresh sessions). Mutates `m` only on 'ok'. */
function applySerially(m: Model, op: Op): string {
  const actorRole = m.get(op.actor);
  if (actorRole === undefined) return 'not_found';
  if (op.kind === 'leave') {
    const after = new Map(m);
    after.delete(op.actor);
    if (modelOwners(after) < 1) return 'last_owner';
    m.delete(op.actor);
    return 'ok';
  }
  const targetRole = m.get(op.target);
  if (targetRole === undefined) return 'not_found';
  if (op.actor === op.target) return 'forbidden';
  if (actorRole === 'member' || actorRole === 'viewer') return 'forbidden';
  const to = op.kind === 'changeRole' ? op.to : undefined;
  if (actorRole === 'admin') {
    if (!LOW.includes(targetRole)) return 'forbidden';
    if (to !== undefined && !LOW.includes(to)) return 'forbidden';
  }
  const touchesOwner = targetRole === 'owner' || to === 'owner';
  if (touchesOwner && actorRole !== 'owner') return 'forbidden';
  if (op.kind === 'remove') m.delete(op.target);
  else if (to !== undefined) m.set(op.target, to);
  if (modelOwners(m) < 1) throw new Error('model: an operation that is allowed left zero owners');
  return 'ok';
}

// ---- parties and the forced-schedule engine ---------------------------------------------------------------------

const DOOR_READ = /from "memberships"/;
const COMMIT = /^commit$/;

class Party {
  readonly gate: Gate;
  readonly doorRead: Pause | undefined;
  commit: Pause | undefined;
  outcome: Promise<string> | undefined;
  constructor(
    readonly label: string,
    readonly orgId: string,
    readonly op: Op,
    options: { parkAtDoorRead: boolean; parkBeforeCommit?: boolean; parkAfterRead?: number },
  ) {
    this.gate = new Gate(db.appUrl, label);
    gates.push(this.gate);
    // `parkAfterRead` n > 1 lets the first n-1 membership reads pass and parks after the n-th (mutant analysis only)
    for (let i = 1; i < (options.parkAfterRead ?? 1); i++)
      this.gate.pauseAfter(DOOR_READ).release();
    this.doorRead = options.parkAtDoorRead ? this.gate.pauseAfter(DOOR_READ) : undefined;
    if (options.parkBeforeCommit === true) this.commit = this.gate.pauseBefore(COMMIT);
  }
  start(): void {
    this.outcome = outcomeOf(() =>
      withMember(
        this.gate.pool,
        { userId: uid[this.op.actor], orgId: this.orgId, action: actionOf(this.op) },
        (repos) => call(repos, this.op),
        { lockTimeoutMs: LOCK_TIMEOUT_MS },
      ),
    );
  }
}

/** Polls (owner role) until `waiter` is blocked by `holder`, the waiter finishes, or 5 s pass. */
async function isBlockedBy(waiter: Party, holder: Party): Promise<boolean> {
  // An object property, not a `let`: TypeScript cannot see that the callback below flips it during the awaits.
  const state = { settled: false };
  void waiter.outcome?.then(() => {
    state.settled = true;
  });
  const deadline = Date.now() + 5000;
  while (!state.settled && Date.now() < deadline) {
    const { rows } = await owner.query<{ b: number[] }>('SELECT pg_blocking_pids($1) AS b', [
      waiter.gate.pid,
    ]);
    if (rows[0]?.b.includes(holder.gate.pid) === true) return true;
    await new Promise((r) => setTimeout(r, 15));
  }
  return false;
}

interface RunResult {
  trace: string[];
  outcomes: Record<string, string>;
}

/**
 * Runs the parties so that they take the org lock, and commit, in exactly the given order. All of them first read their
 * role and park; then, for each party in order: it is let through while the previous one still holds the lock (parked
 * before COMMIT), so it MUST block; the previous one then commits; the party runs to its own pre-commit park (or fails).
 */
async function runInOrder(name: string, parties: readonly Party[]): Promise<RunResult> {
  const trace: string[] = [];
  const outcomes: Record<string, string> = {};
  for (const p of parties) p.start();
  for (const p of parties) {
    await p.doorRead?.reached;
    trace.push(`${p.label}:read`);
  }
  let holder: Party | undefined;
  const finish = async (p: Party): Promise<void> => {
    p.commit?.release();
    const o = await p.outcome;
    outcomes[p.label] = o ?? 'no outcome';
    trace.push(`${p.label}:${o ?? 'no outcome'}`);
  };
  for (const p of parties) {
    p.commit = p.gate.pauseBefore(COMMIT);
    p.doorRead?.release();
    if (holder !== undefined) {
      const blocked = await isBlockedBy(p, holder);
      trace.push(blocked ? `${p.label}:blocked-by-${holder.label}` : `${p.label}:NOT-BLOCKED`);
      expect
        .soft(blocked, `schedule ${name}: ${p.label} was not blocked by ${holder.label}`)
        .toBe(true);
      await finish(holder);
      holder = undefined;
    }
    const where = await Promise.race([
      p.commit.reached.then(() => 'holds-lock'),
      (p.outcome ?? Promise.resolve('no outcome')).then(() => 'settled'),
    ]);
    if (where === 'holds-lock') {
      trace.push(`${p.label}:holds-lock`);
      holder = p;
    } else {
      outcomes[p.label] = (await p.outcome) ?? 'no outcome';
      trace.push(`${p.label}:${outcomes[p.label] ?? ''}`);
    }
  }
  if (holder !== undefined) await finish(holder);
  return { trace, outcomes };
}

/** The trace the protocol above must produce, from the model's outcomes in commit order. Hand-derived rule. */
function expectedTrace(order: readonly string[], statuses: readonly string[]): string[] {
  const t = order.map((l) => `${l}:read`);
  let holder: string | undefined;
  let holderStatus = '';
  order.forEach((l, i) => {
    const status = statuses[i] ?? '';
    if (holder !== undefined) {
      t.push(`${l}:blocked-by-${holder}`, `${holder}:${holderStatus}`);
      holder = undefined;
    }
    if (status === 'ok') {
      t.push(`${l}:holds-lock`);
      holder = l;
      holderStatus = status;
    } else t.push(`${l}:${status}`);
  });
  if (holder !== undefined) t.push(`${holder}:${holderStatus}`);
  return t;
}

/** Runs one ordered schedule and checks trace, statuses, final state, audit count and the safety property. */
async function checkOrdered(
  name: string,
  members: readonly (readonly [Label, OrgRole])[],
  ops: readonly { label: string; op: Op }[], // in COMMIT order
): Promise<void> {
  const orgId = await newOrg(members);
  const parties = ops.map(({ label, op }) => new Party(label, orgId, op, { parkAtDoorRead: true }));
  const { trace, outcomes } = await runInOrder(name, parties);

  const model: Model = new Map(members.map(([l, r]) => [l, r]));
  const statuses = ops.map(({ op }) => applySerially(model, op));
  const order = ops.map((o) => o.label);
  const detail = `schedule ${name}; trace: ${trace.join(' > ')}`;
  // the safety property FIRST and on its own: a run without the lock must name "owners >= 1" before anything else
  expect.soft(await ownersOf(orgId), `owners >= 1 (safety): ${detail}`).toBeGreaterThanOrEqual(1);
  expect(trace, detail).toEqual(expectedTrace(order, statuses));
  expect(
    ops.map(({ label }) => outcomes[label]),
    detail,
  ).toEqual(statuses);
  expect(await finalRoles(orgId), detail).toEqual(Object.fromEntries(model));
  expect(await auditCount(orgId), detail).toBe(statuses.filter((s) => s === 'ok').length);
}

const orders = <T>(items: readonly T[]): T[][] =>
  items.length <= 1
    ? [[...items]]
    : items.flatMap((x, i) =>
        orders([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [x, ...rest]),
      );

// ---- schedules ---------------------------------------------------------------------------------------------------

describe('model self-check (the oracle is not the repository): a few serial cases by hand', () => {
  it('leave of the last owner is refused; two owners may each leave once', () => {
    const m: Model = new Map<Label, OrgRole>([['u1', 'owner']]);
    expect(applySerially(m, { kind: 'leave', actor: 'u1' })).toBe('last_owner');
    const two: Model = new Map<Label, OrgRole>([
      ['u1', 'owner'],
      ['u2', 'owner'],
    ]);
    expect(applySerially(two, { kind: 'leave', actor: 'u1' })).toBe('ok');
    expect(applySerially(two, { kind: 'leave', actor: 'u2' })).toBe('last_owner');
    expect(applySerially(two, { kind: 'leave', actor: 'u1' })).toBe('not_found');
  });
  it('a demoted owner can no longer demote the other', () => {
    const m: Model = new Map<Label, OrgRole>([
      ['u1', 'owner'],
      ['u2', 'owner'],
    ]);
    expect(applySerially(m, { kind: 'changeRole', actor: 'u1', target: 'u2', to: 'admin' })).toBe(
      'ok',
    );
    expect(applySerially(m, { kind: 'changeRole', actor: 'u2', target: 'u1', to: 'admin' })).toBe(
      'forbidden',
    );
    expect(modelOwners(m)).toBe(1);
  });
});

describe('S1 leave x leave (2 owners): the loser keeps its authority and meets the recount (409)', () => {
  for (const [first, second] of [
    ['A', 'B'],
    ['B', 'A'],
  ] as const) {
    it(`commit order ${first}, ${second}`, async () => {
      const who = { A: 'u1', B: 'u2' } as const;
      const result = checkOrdered(
        `S1 ${first}${second}`,
        [
          ['u1', 'owner'],
          ['u2', 'owner'],
        ],
        [first, second].map((label) => ({
          label,
          op: { kind: 'leave', actor: who[label] } as const,
        })),
      );
      await result;
    }, 60_000);
  }

  it('the trace of the A, B schedule, written out by hand', async () => {
    const orgId = await newOrg([
      ['u1', 'owner'],
      ['u2', 'owner'],
    ]);
    const a = new Party('A', orgId, { kind: 'leave', actor: 'u1' }, { parkAtDoorRead: true });
    const b = new Party('B', orgId, { kind: 'leave', actor: 'u2' }, { parkAtDoorRead: true });
    const { trace } = await runInOrder('S1 literal', [a, b]);
    expect(trace).toEqual([
      'A:read',
      'B:read',
      'A:holds-lock',
      'B:blocked-by-A',
      'A:ok',
      'B:last_owner',
    ]);
    expect(await ownersOf(orgId)).toBe(1);
  }, 60_000);
});

describe('S2 cross-demote: each owner demotes the other; the loser has become an admin and is refused (403)', () => {
  for (const order of [
    ['A', 'B'],
    ['B', 'A'],
  ]) {
    it(`commit order ${order.join(', ')}`, async () => {
      const ops = {
        A: { kind: 'changeRole', actor: 'u1', target: 'u2', to: 'admin' } as const,
        B: { kind: 'changeRole', actor: 'u2', target: 'u1', to: 'admin' } as const,
      };
      await checkOrdered(
        `S2 ${order.join('')}`,
        [
          ['u1', 'owner'],
          ['u2', 'owner'],
        ],
        order.map((label) => ({ label, op: ops[label as 'A' | 'B'] })),
      );
    }, 60_000);
  }
});

describe('S3 cross-remove: each owner removes the other; the loser is no longer a member (404)', () => {
  for (const order of [
    ['A', 'B'],
    ['B', 'A'],
  ]) {
    it(`commit order ${order.join(', ')}`, async () => {
      const ops = {
        A: { kind: 'remove', actor: 'u1', target: 'u2' } as const,
        B: { kind: 'remove', actor: 'u2', target: 'u1' } as const,
      };
      await checkOrdered(
        `S3 ${order.join('')}`,
        [
          ['u1', 'owner'],
          ['u2', 'owner'],
        ],
        order.map((label) => ({ label, op: ops[label as 'A' | 'B'] })),
      );
    }, 60_000);
  }
});

describe('S4 three owners demote each other in a cycle (O1->O2, O2->O3, O3->O1): all 6 commit orders', () => {
  const ops = {
    A: { kind: 'changeRole', actor: 'u1', target: 'u2', to: 'admin' } as const,
    B: { kind: 'changeRole', actor: 'u2', target: 'u3', to: 'admin' } as const,
    C: { kind: 'changeRole', actor: 'u3', target: 'u1', to: 'admin' } as const,
  };
  for (const order of orders(['A', 'B', 'C'])) {
    it(`commit order ${order.join(', ')}`, async () => {
      await checkOrdered(
        `S4 ${order.join('')}`,
        [
          ['u1', 'owner'],
          ['u2', 'owner'],
          ['u3', 'owner'],
        ],
        order.map((label) => ({ label, op: ops[label as 'A' | 'B' | 'C'] })),
      );
    }, 60_000);
  }
});

describe('S5 N owners leave at once (released from one barrier; the order is decided by PostgreSQL)', () => {
  for (const n of [2, 3, 5]) {
    it(`${String(n)} owners, 20 repetitions: exactly ${String(n - 1)} leave, one gets 409, one owner remains`, async () => {
      for (let rep = 0; rep < 20; rep++) {
        const labels = USERS.slice(0, n);
        const orgId = await newOrg(labels.map((l) => [l, 'owner'] as const));
        const parties = labels.map(
          (l) => new Party(`P${l}`, orgId, { kind: 'leave', actor: l }, { parkAtDoorRead: true }),
        );
        for (const p of parties) p.start();
        for (const p of parties) await p.doorRead?.reached; // every transaction has read "I am an owner"
        for (const p of parties) p.doorRead?.release();
        const outcomes = await Promise.all(
          parties.map((p) => p.outcome ?? Promise.resolve('no outcome')),
        );
        const ok = outcomes.filter((o) => o === 'ok').length;
        const rejected = outcomes.filter((o) => o === 'last_owner').length;
        const ctx = `n=${String(n)} rep=${String(rep)} outcomes=${outcomes.join(',')}`;
        expect
          .soft(await ownersOf(orgId), `owners >= 1 (safety): ${ctx}`)
          .toBeGreaterThanOrEqual(1);
        expect(ok, ctx).toBe(n - 1);
        expect(rejected, ctx).toBe(1);
        expect(await ownersOf(orgId), `exactly one owner left: ${ctx}`).toBe(1);
        expect(await auditCount(orgId), ctx).toBe(n - 1);
        await Promise.all(parties.map((p) => p.gate.close()));
      }
    }, 120_000);
  }
});

async function staleTargetSchedule(parkAfterRead: number): Promise<void> {
  // owners: u1 only; admin u2 (= X); member u3 (= M)
  const orgId = await newOrg([
    ['u1', 'owner'],
    ['u2', 'admin'],
    ['u3', 'member'],
  ]);
  const trace: string[] = [];
  // 1. A = X removes M; A has read (its role, and with parkAfterRead 2 also the target) and parks
  const a = new Party(
    'A',
    orgId,
    { kind: 'remove', actor: 'u2', target: 'u3' },
    { parkAtDoorRead: true, parkAfterRead },
  );
  a.start();
  await a.doorRead?.reached;
  trace.push('A:read');
  // 2. P = O1 promotes M to owner, commits
  const p = await outcomeOf(() =>
    database.withMember({ userId: uid.u1, orgId, action: 'member:role_change' }, (r) =>
      r.members.changeRole({ userId: uid.u3, role: 'owner', sessionCreatedAt: new Date() }),
    ),
  );
  trace.push(`P:${p}`);
  expect(await ownersOf(orgId)).toBe(2);
  // 3. Q = O1 leaves and parks BEFORE commit, holding the org lock
  const q = new Party(
    'Q',
    orgId,
    { kind: 'leave', actor: 'u1' },
    { parkAtDoorRead: false, parkBeforeCommit: true },
  );
  q.start();
  await q.commit?.reached;
  trace.push('Q:holds-lock');
  // 4. A is let through: it must block behind Q; Q commits; A then sees the CURRENT state
  a.doorRead?.release();
  const blocked = await isBlockedBy(a, q);
  trace.push(blocked ? 'A:blocked-by-Q' : 'A:NOT-BLOCKED');
  expect.soft(blocked, 'schedule S6: A was not blocked by Q').toBe(true);
  q.commit?.release();
  trace.push(`Q:${(await q.outcome) ?? ''}`);
  trace.push(`A:${(await a.outcome) ?? ''}`);

  const detail = `trace: ${trace.join(' > ')}`;
  // the safety property, on its own and FIRST
  expect.soft(await ownersOf(orgId), `owners >= 1 (safety): ${detail}`).toBeGreaterThanOrEqual(1);
  // the exact outcome, separately: serial order P, Q, A. A (admin) meets an owner: forbidden
  const model: Model = new Map<Label, OrgRole>([
    ['u1', 'owner'],
    ['u2', 'admin'],
    ['u3', 'member'],
  ]);
  const serial = [
    applySerially(model, { kind: 'changeRole', actor: 'u1', target: 'u3', to: 'owner' }),
    applySerially(model, { kind: 'leave', actor: 'u1' }),
    applySerially(model, { kind: 'remove', actor: 'u2', target: 'u3' }),
  ];
  expect(serial).toEqual(['ok', 'ok', 'forbidden']);
  expect(trace, detail).toEqual([
    'A:read',
    'P:ok',
    'Q:holds-lock',
    'A:blocked-by-Q',
    'Q:ok',
    'A:forbidden',
  ]);
  expect(await finalRoles(orgId), detail).toEqual(Object.fromEntries(model));
  expect(await auditCount(orgId), detail).toBe(2); // P and Q only
}

describe('S6 stale target (plan §10): the actor read "admin", the target became an owner, the last other owner left', () => {
  it('the removal is refused (403) after waiting for the leaving owner; one owner remains and nothing from A was written', async () => {
    await staleTargetSchedule(1);
  }, 60_000);

  // Mutant analysis only. Parking after the SECOND membership read parks the actor after the target read that a
  // "lock only when the target is an owner" design would act on. With the real implementation that second read is the
  // actor re-read UNDER the lock, so the parked actor would hold the lock and the promotion could never commit: the
  // variant is meaningful only for the mutants S2f / S2f+S18 (docs/results/m2c2-predictions.md), hence the switch.
  it.skipIf(process.env.M2C2_MUTANT_SCHEDULE !== '1')(
    'S6m (mutant analysis, NOT for the real implementation): parked after the pre-lock target read',
    async () => {
      await staleTargetSchedule(2);
    },
    60_000,
  );
});

describe('S7 stale actor: O2 read "owner" and removes an admin; meanwhile O1 demoted O2', () => {
  it('the removal is refused (403): the actor is re-read under the lock, the admin is still a member', async () => {
    const orgId = await newOrg([
      ['u1', 'owner'],
      ['u2', 'owner'],
      ['u3', 'admin'],
    ]);
    const trace: string[] = [];
    const a = new Party(
      'A',
      orgId,
      { kind: 'remove', actor: 'u2', target: 'u3' },
      { parkAtDoorRead: true },
    );
    a.start();
    await a.doorRead?.reached;
    trace.push('A:read');
    const b = await outcomeOf(() =>
      database.withMember({ userId: uid.u1, orgId, action: 'member:role_change' }, (r) =>
        r.members.changeRole({ userId: uid.u2, role: 'admin', sessionCreatedAt: new Date() }),
      ),
    );
    trace.push(`B:${b}`);
    a.doorRead?.release();
    trace.push(`A:${(await a.outcome) ?? ''}`);
    const detail = `trace: ${trace.join(' > ')}`;
    expect(trace, detail).toEqual(['A:read', 'B:ok', 'A:forbidden']);
    expect(await finalRoles(orgId), detail).toEqual({ u1: 'owner', u2: 'admin', u3: 'admin' });
    expect(await ownersOf(orgId)).toBeGreaterThanOrEqual(1);
    expect(await auditCount(orgId), detail).toBe(1); // B only
  }, 60_000);
});

describe('S8 scope of the lock', () => {
  it('another org is not blocked, project and audit inserts of the SAME org are not blocked, an org rename of the same org is', async () => {
    const orgA = await newOrg([
      ['u1', 'owner'],
      ['u2', 'member'],
    ]);
    const orgB = await newOrg([
      ['u1', 'owner'],
      ['u3', 'member'],
    ]);
    const holder = new Party(
      'Q',
      orgA,
      { kind: 'changeRole', actor: 'u1', target: 'u2', to: 'viewer' },
      { parkAtDoorRead: false, parkBeforeCommit: true },
    );
    holder.start();
    await holder.commit?.reached; // Q holds org A's lock

    const within = async <T>(p: Promise<T>, ms: number): Promise<T | 'pending'> =>
      Promise.race([
        p,
        new Promise<'pending'>((r) =>
          setTimeout(() => {
            r('pending');
          }, ms),
        ),
      ]);

    // (a) org B: a member mutation completes while org A is held
    const other = await within(
      outcomeOf(() =>
        database.withMember({ userId: uid.u3, orgId: orgB, action: 'member:leave' }, (r) =>
          r.members.leave(),
        ),
      ),
      3000,
    );
    expect(other, "a mutation of ANOTHER org was blocked by org A's lock").toBe('ok');

    // (b) org A: a project insert and its audit event (foreign keys take KEY SHARE on the org row) are not blocked
    const project = await within(
      outcomeOf(() =>
        database.withMember({ userId: uid.u1, orgId: orgA, action: 'project:create' }, (r) =>
          r.projects.create({ slug: 'during-lock', name: 'During lock' }),
        ),
      ),
      3000,
    );
    expect(project, 'a project insert of the SAME org was blocked (over-locking)').toBe('ok');

    // (c) org A: a rename needs a conflicting row lock: it waits for the holder (documented contention)
    const renamer = new Gate(db.appUrl, 'R');
    gates.push(renamer);
    const rename = outcomeOf(() =>
      withMember(
        renamer.pool,
        { userId: uid.u1, orgId: orgA, action: 'org:update' },
        (r) => r.orgs.update({ name: 'Renamed during lock' }),
        { lockTimeoutMs: LOCK_TIMEOUT_MS },
      ),
    );
    const blockedRename = await (async (): Promise<boolean> => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        try {
          const { rows } = await owner.query<{ b: number[] }>('SELECT pg_blocking_pids($1) AS b', [
            renamer.pid,
          ]);
          if (rows[0]?.b.includes(holder.gate.pid) === true) return true;
        } catch {
          // the renamer has not opened its connection yet: poll again
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      return false;
    })();
    expect(blockedRename, 'the rename was not blocked by the member mutation').toBe(true);
    holder.commit?.release();
    expect(await holder.outcome).toBe('ok');
    expect(await rename).toBe('ok');
    expect(await finalRoles(orgA)).toEqual({ u1: 'owner', u2: 'viewer' });
  }, 60_000);
});

describe('SUPPLEMENTARY stress (uncontrolled; it can pass by luck and is NOT part of the proof)', () => {
  it('200 random member operations from 8 connections on a 3-owner org: at least one owner at the end, no unexpected error, every audit row valid', async () => {
    const members: (readonly [Label, OrgRole])[] = [
      ['u1', 'owner'],
      ['u2', 'owner'],
      ['u3', 'owner'],
      ['u4', 'admin'],
      ['u5', 'member'],
      ['u6', 'viewer'],
    ];
    const orgId = await newOrg(members);
    const roles: OrgRole[] = ['owner', 'admin', 'member', 'viewer'];
    // a small deterministic generator, so a failure can be replayed
    let seed = 20261229;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)] as T;
    const ops: Op[] = Array.from({ length: 200 }, (): Op => {
      const actor = pick(USERS);
      const target = pick(USERS);
      const kind = rnd(3);
      if (kind === 0) return { kind: 'leave', actor };
      if (kind === 1) return { kind: 'remove', actor, target };
      return { kind: 'changeRole', actor, target, to: pick(roles) };
    });
    const seen = new Map<string, number>();
    let next = 0;
    // Without re-seating, 190 of 200 operations hit people who already left (observed once: not_found 188). Before each
    // operation the owner role (harness exception) puts the actor and the target back if they are not active members.
    // Adding a member never removes an owner, so it cannot hide an invariant violation.
    const WEIGHTED: OrgRole[] = ['owner', 'owner', 'admin', 'admin', 'member', 'viewer'];
    const reseat = async (label: Label): Promise<void> => {
      const active = await owner.query(
        'SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL',
        [orgId, uid[label]],
      );
      if (active.rowCount === 0) {
        await seedMember(owner, orgId, uid[label], pick(WEIGHTED)).catch(() => undefined); // lost a race: fine
      }
    };
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = next++;
        const op = ops[i];
        if (op === undefined) return;
        await reseat(op.actor);
        if (op.kind !== 'leave') await reseat(op.target);
        const o = await outcomeOf(() =>
          database.withMember({ userId: uid[op.actor], orgId, action: actionOf(op) }, (repos) =>
            call(repos, op),
          ),
        );
        seen.set(o, (seen.get(o) ?? 0) + 1);
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    const summary = JSON.stringify(Object.fromEntries(seen));
    expect(await ownersOf(orgId), `owners at the end; outcomes ${summary}`).toBeGreaterThanOrEqual(
      1,
    );
    // with the lock nothing may conflict or time out (the CAS conflict is only reachable when the lock is missing)
    expect(
      [...seen.keys()].filter((k) => k === 'org_busy' || k === 'conflict'),
      summary,
    ).toEqual([]);
    // not vacuous: the operations really did things (observed share is reported in the notes, not asserted tightly)
    expect(seen.get('ok') ?? 0, summary).toBeGreaterThanOrEqual(20);
    const rows = await owner.query<{ action: string; details: unknown }>(
      "SELECT action, details FROM audit_events WHERE org_id = $1 AND action LIKE 'member.%'",
      [orgId],
    );
    // an 'ok' that changed nothing (a role change to the same role) writes no event, so events <= ok
    expect(rows.rows.length, summary).toBeGreaterThanOrEqual(1);
    expect(rows.rows.length, summary).toBeLessThanOrEqual(seen.get('ok') ?? 0);
    for (const row of rows.rows) {
      const schema = AUDIT_DETAILS[row.action as 'member.removed'];
      expect(
        schema.safeParse(row.details).success,
        `${row.action} ${JSON.stringify(row.details)}`,
      ).toBe(true);
    }
  }, 120_000);
});
