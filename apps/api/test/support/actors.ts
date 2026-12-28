import { createDatabase } from '@driftguard/db';

import {
  freshId,
  membershipDigestByUrl,
  readMembershipsByUrl,
  readSessionCreatedAtByUrl,
  seedMemberByUrl,
  seedUserByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import type { MemberRole } from '../../../../packages/db/test/harness/owner-url.js';
import { parseJson } from './http.js';
import {
  addressBook,
  cookieHeader,
  recordHookTime,
  registerVerified,
  signIn,
  uniqueEmail,
} from './stack.js';
import type { Stack } from './stack.js';

export const ROLES: readonly MemberRole[] = ['owner', 'admin', 'member', 'viewer'];

/** A signed-in user with a live session cookie and a loopback address of their own (separate rate-limit buckets). */
export interface Actor {
  readonly role: MemberRole;
  readonly userId: string;
  /** Synthetic (`@example.test`). Needed to sign in a second time and to know what the member list must show. */
  readonly email: string;
  /** The shared test password; a throwaway account. Never written to evidence. */
  readonly password: string;
  /** `Cookie` header value. A throwaway session of a throwaway user; never written to evidence. */
  readonly cookie: string;
  readonly address: string;
}

export interface OrgFixture {
  readonly label: 'A' | 'B';
  readonly orgId: string;
  /**
   * One id per fixture kind a route may declare (`FixtureKind`), all belonging to THIS org. `member` is the userId of the
   * org's VIEWER actor (no extra rows). It is only for requests that cannot succeed (foreign org, mixed id, malformed
   * org, invalid body). A request that could succeed uses a provisioned target instead (see `provisionTarget`); a
   * success on a shared id fails `perform()` and `assertSharedActorsIntact`.
   */
  readonly fixtures: { readonly project: string; readonly member: string };
  readonly users: Readonly<Record<MemberRole, Actor>>;
}

export interface Actors {
  readonly A: OrgFixture;
  readonly B: OrgFixture;
  close(): Promise<void>;
}

/** Every shared fixture member id handed out by `openActors` (or registered by a unit test) in this process. */
const FIXTURE_MEMBER_IDS = new Set<string>();

export function registerFixtureMembers(actors: Pick<Actors, 'A' | 'B'>): void {
  FIXTURE_MEMBER_IDS.add(actors.A.fixtures.member);
  FIXTURE_MEMBER_IDS.add(actors.B.fixtures.member);
}

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Does the path carry a shared fixture member id? (case-insensitive: Express matches the path that way) */
export function pathHasFixtureMember(path: string): boolean {
  const ids = path.match(UUID_IN_TEXT) ?? [];
  return ids.some((id) => FIXTURE_MEMBER_IDS.has(id.toLowerCase()));
}

/** The route with every id replaced, safe to print: `PATCH /api/orgs/:id/members/:id`. */
export function routeLabelOf(method: string, path: string): string {
  return `${method} ${path.replace(UUID_IN_TEXT, ':id')}`;
}

/** What `assertSharedActorsIntact` compares with: the 8 users and the md5 of their membership rows at the start. */
const INTEGRITY = new WeakMap<object, { userIds: string[]; orgIds: string[]; digest: string }>();

function sharedActorsOf(actors: Pick<Actors, 'A' | 'B'>): { orgId: string; actor: Actor }[] {
  return [actors.A, actors.B].flatMap((org) =>
    ROLES.map((role) => ({ orgId: org.orgId, actor: org.users[role] })),
  );
}

async function signUpActor(stack: Stack, role: MemberRole, address: string): Promise<Actor> {
  const registered = await registerVerified(stack, address, uniqueEmail(role));
  const login = await signIn(stack, address, registered.email, registered.password);
  if (login.status !== 200) throw new Error(`sign-in failed: ${String(login.status)}`);
  const cookie = cookieHeader(login);
  const me = await stack.request({ path: '/api/me', headers: { cookie }, from: address });
  const body = parseJson(me) as { user?: { id?: unknown } };
  if (me.status !== 200 || typeof body.user?.id !== 'string') {
    throw new Error(`GET /api/me failed during actor setup: ${String(me.status)}`);
  }
  return {
    role,
    userId: body.user.id,
    email: registered.email,
    password: registered.password,
    cookie,
    address,
  };
}

/**
 * Org A and org B, one user per role in each (8 users), every one created through the REAL flow: sign-up, mailed
 * verification link, sign-in, each from its own loopback address. The org and its owner membership come from
 * `createOrgWithOwner` (the function behind `POST /api/orgs`), the other three memberships from the owner-role harness
 * helper, and one project per org through `withMember`. These are NAMED HARNESS EXCEPTIONS: the app role cannot add a
 * second member (no route does until the invitations of M6).
 */
export async function openActors(stack: Stack, secondOctet: number): Promise<Actors> {
  const started = performance.now();
  const next = addressBook(secondOctet);
  const database = createDatabase(stack.db.appUrl);

  async function buildOrg(label: 'A' | 'B'): Promise<OrgFixture> {
    const users = await Promise.all(ROLES.map((role) => signUpActor(stack, role, next())));
    const byRole = Object.fromEntries(users.map((user) => [user.role, user])) as Record<
      MemberRole,
      Actor
    >;
    const { orgId } = await database.createOrgWithOwner(byRole.owner.userId, {
      slug: `probe-org-${label.toLowerCase()}`,
      name: `Probe org ${label}`,
    });
    for (const role of ROLES) {
      if (role !== 'owner') {
        await seedMemberByUrl(stack.db.ownerUrl, orgId, byRole[role].userId, role);
      }
    }
    // FIXTURE (named exception, like seedMemberByUrl): the unaudited M1 door, so the fixture adds no `project.created`
    // event and the N03 audit deltas count only what the request under test wrote. The audited path is E1 and N03 itself.
    const project = await database.withTenant(orgId, async (repos) => {
      const created = await repos.projects.create({
        slug: `probe-project-${label.toLowerCase()}`,
        name: `Probe project ${label}`,
      });
      return created.id;
    });
    return {
      label,
      orgId,
      fixtures: { project, member: byRole.viewer.userId },
      users: byRole,
    };
  }

  try {
    const [A, B] = await Promise.all([buildOrg('A'), buildOrg('B')]);
    const actors: Actors = { A, B, close: () => database.close() };
    registerFixtureMembers(actors);
    const userIds = sharedActorsOf(actors).map((entry) => entry.actor.userId);
    const orgIds = [A.orgId, B.orgId];
    INTEGRITY.set(actors, {
      userIds,
      orgIds,
      digest: await membershipDigestByUrl(stack.db.ownerUrl, userIds, orgIds),
    });
    recordHookTime('openActors', started);
    return actors;
  } catch (error) {
    await database.close();
    throw error;
  }
}

/**
 * The shared actors were never consumed (amendment 1): by owner-role reads, each of the 8 still has exactly one
 * membership row in its org, with its original role, active, and the md5 of all their membership rows is the one taken
 * in `openActors`. Called in the `afterAll` of every suite that opens actors. Throws (so a negative control can expect it).
 */
export async function assertSharedActorsIntact(stack: Stack, actors: Actors): Promise<void> {
  const problems: string[] = [];
  for (const { orgId, actor } of sharedActorsOf(actors)) {
    const rows = await readMembershipsByUrl(stack.db.ownerUrl, orgId, actor.userId);
    const row = rows[0];
    if (rows.length !== 1 || row === undefined) {
      problems.push(`${actor.role}: ${String(rows.length)} membership rows`);
    } else if (row.role !== actor.role || row.removedAt !== null) {
      problems.push(`${actor.role}: role or active state changed`);
    }
  }
  const baseline = INTEGRITY.get(actors);
  if (baseline === undefined) {
    problems.push('no integrity baseline was recorded for these actors');
  } else if (
    (await membershipDigestByUrl(stack.db.ownerUrl, baseline.userIds, baseline.orgIds)) !==
    baseline.digest
  ) {
    problems.push('the md5 of the shared actors membership rows changed');
  }
  if (problems.length > 0) {
    throw new Error(`a shared actor was consumed or changed: ${problems.join('; ')}`);
  }
}

/** A passive member: a seeded user (never signs in) with an ACTIVE membership of `role` in `org`. */
export interface ProvisionedTarget {
  readonly userId: string;
  readonly membershipId: string;
  readonly email: string;
  readonly role: MemberRole;
}

export async function provisionTarget(
  stack: Stack,
  org: Pick<OrgFixture, 'orgId'>,
  role: MemberRole,
  label = 'target',
): Promise<ProvisionedTarget> {
  const user = await seedUserByUrl(stack.db.ownerUrl, label);
  const membershipId = await seedMemberByUrl(stack.db.ownerUrl, org.orgId, user.userId, role);
  return { userId: user.userId, membershipId, email: user.email, role };
}

/** A disposable actor: a real sign-up with exactly ONE session row, then an ACTIVE membership of `role` in `org`. */
export interface ProvisionedActor extends Actor {
  readonly membershipId: string;
}

export async function provisionActor(
  stack: Stack,
  org: Pick<OrgFixture, 'orgId'>,
  role: MemberRole,
  address: string,
): Promise<ProvisionedActor> {
  const actor = await signUpActor(stack, role, address);
  // The aging helper refuses a user with two sessions, and it must stay that way: provisioning has to deliver ONE.
  const sessions = await readSessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
  if (sessions.length !== 1) {
    throw new Error(
      `provisionActor: expected exactly one session row for a new actor, found ${String(sessions.length)}`,
    );
  }
  const membershipId = await seedMemberByUrl(stack.db.ownerUrl, org.orgId, actor.userId, role);
  return { ...actor, membershipId };
}

/** Creates disposable orgs through `createOrgWithOwner` (the function behind `POST /api/orgs`). One pool; close it. */
export interface OrgFactory {
  create(ownerUserId: string, label?: string): Promise<string>;
  close(): Promise<void>;
}

export function openOrgFactory(stack: Stack): OrgFactory {
  const database = createDatabase(stack.db.appUrl);
  return {
    async create(ownerUserId, label = 'disposable') {
      // the LAST characters of a UUIDv7 are random; the first 8 are a timestamp and repeat within a few seconds
      const slug = `${label}-${freshId().slice(-12)}`;
      const { orgId } = await database.createOrgWithOwner(ownerUserId, {
        slug,
        name: `Disposable ${label}`,
      });
      return orgId;
    },
    close: () => database.close(),
  };
}

/** A disposable org with its own freshly signed-up owner (exactly one session row for that owner). */
export interface DisposableOrg {
  readonly orgId: string;
  readonly owner: ProvisionedActor;
}

export async function provisionOrg(
  stack: Stack,
  factory: OrgFactory,
  address: string,
  label = 'disposable',
): Promise<DisposableOrg> {
  const owner = await signUpActor(stack, 'owner', address);
  const sessions = await readSessionCreatedAtByUrl(stack.db.ownerUrl, owner.userId);
  if (sessions.length !== 1) {
    throw new Error(
      `provisionOrg: expected exactly one session row, found ${String(sessions.length)}`,
    );
  }
  const orgId = await factory.create(owner.userId, label);
  const rows = await readMembershipsByUrl(stack.db.ownerUrl, orgId, owner.userId);
  const membershipId = rows[0]?.id;
  if (membershipId === undefined) throw new Error('provisionOrg: the owner has no membership row');
  return { orgId, owner: { ...owner, membershipId } };
}

/** A second sign-in of the same user: a second session and a second cookie, from a fresh address. */
export async function secondSession(
  stack: Stack,
  actor: Pick<Actor, 'email' | 'password'>,
  address: string,
): Promise<{ cookie: string; address: string }> {
  const login = await signIn(stack, address, actor.email, actor.password);
  if (login.status !== 200) throw new Error(`second sign-in failed: ${String(login.status)}`);
  return { cookie: cookieHeader(login), address };
}
