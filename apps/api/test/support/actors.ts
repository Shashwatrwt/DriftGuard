import { createDatabase } from '@driftguard/db';

import { seedMemberByUrl } from '../../../../packages/db/test/harness/owner-url.js';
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
  /** `Cookie` header value. A throwaway session of a throwaway user; never written to evidence. */
  readonly cookie: string;
  readonly address: string;
}

export interface OrgFixture {
  readonly label: 'A' | 'B';
  readonly orgId: string;
  /** One id per fixture kind a route may declare (`FixtureKind`), all belonging to THIS org. */
  readonly fixtures: { readonly project: string };
  readonly users: Readonly<Record<MemberRole, Actor>>;
}

export interface Actors {
  readonly A: OrgFixture;
  readonly B: OrgFixture;
  close(): Promise<void>;
}

/**
 * Org A and org B, one user per role in each (8 users), every one created through the REAL flow: sign-up, mailed
 * verification link, sign-in, each from its own loopback address. The org and its owner membership come from
 * `createOrgWithOwner` (the function behind the future `POST /api/orgs`), the other three memberships from the
 * owner-role harness helper, and one project per org through `withMember`. These are NAMED HARNESS EXCEPTIONS:
 * no route creates an org until 2b-3 or adds a member until 2c, and the app role cannot add a second member.
 */
export async function openActors(stack: Stack, secondOctet: number): Promise<Actors> {
  const started = performance.now();
  const next = addressBook(secondOctet);
  const database = createDatabase(stack.db.appUrl);

  async function signUpUser(role: MemberRole): Promise<Actor> {
    const address = next();
    const registered = await registerVerified(stack, address, uniqueEmail(role));
    const login = await signIn(stack, address, registered.email, registered.password);
    if (login.status !== 200) throw new Error(`sign-in failed: ${String(login.status)}`);
    const cookie = cookieHeader(login);
    const me = await stack.request({ path: '/api/me', headers: { cookie }, from: address });
    const body = parseJson(me) as { user?: { id?: unknown } };
    if (me.status !== 200 || typeof body.user?.id !== 'string') {
      throw new Error(`GET /api/me failed during actor setup: ${String(me.status)}`);
    }
    return { role, userId: body.user.id, cookie, address };
  }

  async function buildOrg(label: 'A' | 'B'): Promise<OrgFixture> {
    const users = await Promise.all(ROLES.map((role) => signUpUser(role)));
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
    return { label, orgId, fixtures: { project }, users: byRole };
  }

  try {
    const [A, B] = await Promise.all([buildOrg('A'), buildOrg('B')]);
    recordHookTime('openActors', started);
    return {
      A,
      B,
      close: () => database.close(),
    };
  } catch (error) {
    await database.close();
    throw error;
  }
}
