import {
  readSessionCreatedAtByUrl,
  setOnlySessionCreatedAtByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { provisionActor, secondSession } from './actors.js';
import type { Actor, OrgFixture, ProvisionedActor } from './actors.js';
import type { Stack } from './stack.js';

/** Ages in seconds; a session is "stale" for the re-authentication rule when older than 15 min (900 s). */
export const STALE_SECONDS = 20 * 60;
export const FRESH_SECONDS = 0;
export const AGE_TOLERANCE_SECONDS = 30;

export const ageSecondsOf = (created: Date): number => (Date.now() - created.getTime()) / 1000;

/**
 * Amendment 3: every aging test reads `created_at` of ALL the user's sessions (oldest first) and asserts the intended
 * ages BEFORE it sends the request under test. A mismatch throws with the observed ages, so a refusal can never be
 * credited to an age the session did not have.
 */
export async function assertSessionAges(
  stack: Stack,
  userId: string,
  expectedSeconds: readonly number[],
): Promise<number[]> {
  const dates = await readSessionCreatedAtByUrl(stack.db.ownerUrl, userId);
  const observed = dates.map(ageSecondsOf);
  const ok =
    observed.length === expectedSeconds.length &&
    observed.every(
      (age, i) => Math.abs(age - (expectedSeconds[i] ?? Number.NaN)) <= AGE_TOLERANCE_SECONDS,
    );
  if (!ok) {
    throw new Error(
      `session ages: expected about [${expectedSeconds.join(', ')}] s (+-${String(AGE_TOLERANCE_SECONDS)}), observed [${observed
        .map((age) => age.toFixed(1))
        .join(', ')}] s`,
    );
  }
  return observed;
}

/**
 * A disposable actor whose ONLY session is `ageSeconds` old (the helper refuses anything but exactly one session row):
 * provision, age, then assert the age. `GET /api/me` is sent by the caller's own checks where needed.
 */
export async function provisionAgedActor(
  stack: Stack,
  org: Pick<OrgFixture, 'orgId'>,
  role: Actor['role'],
  address: string,
  ageSeconds: number,
): Promise<ProvisionedActor> {
  const actor = await provisionActor(stack, org, role, address);
  if (ageSeconds > 0) {
    await setOnlySessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId, ageSeconds);
  }
  await assertSessionAges(stack, actor.userId, [ageSeconds]);
  return actor;
}

/**
 * The same-request control's two cookies: session 1 is aged FIRST (it is the user's only session), THEN the second
 * sign-in creates session 2. Both ages are asserted: [stale, fresh].
 */
export async function provisionStaleAndFreshCookies(
  stack: Stack,
  org: Pick<OrgFixture, 'orgId'>,
  role: Actor['role'],
  next: () => string,
): Promise<{
  actor: ProvisionedActor;
  staleCookie: string;
  freshCookie: string;
  freshAddress: string;
}> {
  const actor = await provisionAgedActor(stack, org, role, next(), STALE_SECONDS);
  const second = await secondSession(stack, actor, next());
  await assertSessionAges(stack, actor.userId, [STALE_SECONDS, FRESH_SECONDS]);
  return {
    actor,
    staleCookie: actor.cookie,
    freshCookie: second.cookie,
    freshAddress: second.address,
  };
}
