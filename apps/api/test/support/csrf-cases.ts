import { freshId } from '../../../../packages/db/test/harness/owner-url.js';
import { AUTH_ALLOWLIST } from '../../src/http/auth-allowlist.js';
import type { RouteTable } from '../../src/http/define-route.js';
import type { HttpResult, RequestSpec } from './http.js';
import { validBodyFor } from './route-cases.js';

/**
 * Generated CSRF cases (spec §5.2 layer 2, N13, T8). Every non-safe request of ours is a target: each non-GET entry of the
 * registry and each non-GET Better Auth endpoint we expose (the allowlist). Bodies are JSON that PARSES (or `{}`), so
 * the result never depends on whether the body parser runs before or after the guard (P-B4 records that order).
 */

/** Credentials of real users the auth targets need, so that WITHOUT the guard a request would really do something. */
export interface CsrfContext {
  /** A verified user who can sign in. */
  readonly email: string;
  readonly password: string;
  /** A registered but unverified address: `send-verification-email` would mail it. */
  readonly unverifiedEmail: string;
  /** `Cookie` header of one live session of the verified user. */
  readonly cookie: string;
}

export interface CsrfTarget {
  readonly source: 'route' | 'auth';
  readonly method: string;
  /** Concrete path (path parameters filled with ids that exist nowhere: the guard answers before any lookup). */
  readonly path: string;
  /** What the target is called in messages, e.g. `POST /api/orgs`. */
  readonly label: string;
  readonly body: (ctx: CsrfContext) => string;
}

const AUTH_BODIES: Readonly<Record<string, (ctx: CsrfContext) => unknown>> = {
  'POST /api/auth/sign-up/email': (ctx) => ({
    name: 'Csrf Probe',
    email: `csrf-${freshId()}@example.test`,
    password: ctx.password,
  }),
  'POST /api/auth/sign-in/email': (ctx) => ({ email: ctx.email, password: ctx.password }),
  'POST /api/auth/sign-out': () => ({}),
  'POST /api/auth/send-verification-email': (ctx) => ({ email: ctx.unverifiedEmail }),
};

/** Non-GET registry routes, then the non-GET entries of the Better Auth allowlist. */
export function csrfTargets(routes: RouteTable): CsrfTarget[] {
  const out: CsrfTarget[] = [];
  for (const def of routes) {
    if (def.method === 'GET') continue;
    const body = validBodyFor(def);
    out.push({
      source: 'route',
      method: def.method,
      path: def.path.replace(/:[A-Za-z][A-Za-z0-9]*/g, () => freshId()),
      label: `${def.method} ${def.path}`,
      body: () => JSON.stringify(body),
    });
  }
  for (const entry of [...AUTH_ALLOWLIST].sort()) {
    const space = entry.indexOf(' ');
    const method = entry.slice(0, space);
    const path = entry.slice(space + 1);
    if (method === 'GET') continue;
    const make = Object.hasOwn(AUTH_BODIES, entry) ? AUTH_BODIES[entry] : undefined;
    if (make === undefined) {
      throw new Error(`no body registered for the auth endpoint ${entry}: add it to AUTH_BODIES`);
    }
    out.push({
      source: 'auth',
      method,
      path,
      label: entry,
      body: (ctx) => JSON.stringify(make(ctx)),
    });
  }
  return out;
}

export type HeaderMap = Record<string, string | undefined>;

export interface CsrfVariant {
  readonly id: string;
  /** `refused`: must be 403. `observe`: only recorded (the spec is silent). */
  readonly kind: 'refused' | 'observe';
  readonly headers: (trustedOrigin: string) => HeaderMap;
}

const JSON_TYPE = 'application/json';

/** `trusted` with another port, derived from the URL (a trusted origin without a port gets 8443). */
function otherPort(trusted: string): string {
  const url = new URL(trusted);
  const port = url.port === '' ? 8443 : Number(url.port) + 1;
  return `${url.protocol}//${url.hostname}:${String(port)}`;
}

function otherScheme(trusted: string): string {
  const url = new URL(trusted);
  return `${url.protocol === 'http:' ? 'https:' : 'http:'}//${url.host}`;
}

/**
 * What the spec names (N13, §5.2): a cross-origin `Origin`, no `Origin` with `Sec-Fetch-Site: cross-site`, `text/plain`,
 * form types. What the spec implies (the rule "Origin trusted, or absent with same-origin, plus JSON"): `Origin: null`,
 * `same-site`, a header-less client, multipart, no Content-Type. Near misses of the trusted origin (owner addition).
 * All `refused` variants must answer 403 whatever the caller.
 */
export const CSRF_VARIANTS: readonly CsrfVariant[] = [
  {
    id: 'cross-origin Origin',
    kind: 'refused',
    headers: () => ({ origin: 'https://evil.example', 'content-type': JSON_TYPE }),
  },
  {
    id: 'no Origin, Sec-Fetch-Site cross-site',
    kind: 'refused',
    headers: () => ({
      origin: undefined,
      'sec-fetch-site': 'cross-site',
      'content-type': JSON_TYPE,
    }),
  },
  {
    id: 'no Origin, Sec-Fetch-Site same-site',
    kind: 'refused',
    headers: () => ({
      origin: undefined,
      'sec-fetch-site': 'same-site',
      'content-type': JSON_TYPE,
    }),
  },
  {
    id: 'no Origin, no Fetch Metadata (header-less client)',
    kind: 'refused',
    headers: () => ({ origin: undefined, 'content-type': JSON_TYPE }),
  },
  {
    id: 'Origin: null',
    kind: 'refused',
    headers: () => ({ origin: 'null', 'content-type': JSON_TYPE }),
  },
  {
    id: 'near miss: trusted origin as a prefix of another host',
    kind: 'refused',
    headers: (trusted) => ({ origin: `${trusted}.evil.example`, 'content-type': JSON_TYPE }),
  },
  {
    id: 'near miss: same host, different port',
    kind: 'refused',
    headers: (trusted) => ({ origin: otherPort(trusted), 'content-type': JSON_TYPE }),
  },
  {
    id: 'near miss: same host and port, different scheme',
    kind: 'refused',
    headers: (trusted) => ({ origin: otherScheme(trusted), 'content-type': JSON_TYPE }),
  },
  {
    id: 'near miss: userinfo form (trusted origin, then @evil)',
    kind: 'refused',
    headers: (trusted) => ({
      origin: `${trusted}@evil.example`,
      'content-type': JSON_TYPE,
    }),
  },
  {
    id: 'trusted Origin, text/plain',
    kind: 'refused',
    headers: (trusted) => ({ origin: trusted, 'content-type': 'text/plain' }),
  },
  {
    id: 'trusted Origin, application/x-www-form-urlencoded',
    kind: 'refused',
    headers: (trusted) => ({
      origin: trusted,
      'content-type': 'application/x-www-form-urlencoded',
    }),
  },
  {
    id: 'trusted Origin, multipart/form-data',
    kind: 'refused',
    headers: (trusted) => ({
      origin: trusted,
      'content-type': 'multipart/form-data; boundary=x',
    }),
  },
  {
    id: 'trusted Origin, no Content-Type',
    kind: 'refused',
    headers: (trusted) => ({ origin: trusted, 'content-type': undefined }),
  },
  {
    // The spec is silent: the code lets a trusted Origin through whatever Sec-Fetch-Site says. Recorded, not asserted.
    id: 'OBSERVE trusted Origin, Sec-Fetch-Site cross-site',
    kind: 'observe',
    headers: (trusted) => ({
      origin: trusted,
      'sec-fetch-site': 'cross-site',
      'content-type': JSON_TYPE,
    }),
  },
];

export const REFUSED_VARIANTS: readonly CsrfVariant[] = CSRF_VARIANTS.filter(
  (variant) => variant.kind === 'refused',
);

/** Requests the generated suite sends: targets x refused variants x {session cookie, no cookie}. */
export function expectedRowCount(targets: readonly CsrfTarget[]): number {
  return targets.length * REFUSED_VARIANTS.length * 2;
}

export type Send = (spec: RequestSpec) => Promise<HttpResult>;

export interface CsrfRun {
  /** Addresses (octets) to send from: a fresh one per call keeps Better Auth's per-IP limiter out of the result. */
  readonly nextAddress: () => string;
  readonly trustedOrigin: string;
  readonly ctx: CsrfContext;
}

/**
 * Sends every refused variant to every target, with and without a session, and returns one message per violation:
 * a status other than 403, a body other than the exact fixed envelope, or a `Set-Cookie`. An empty list means the
 * guard held; a CONTROL must show the same function returns a non-empty list when the guard is missing.
 */
export async function crossSiteViolations(
  send: Send,
  targets: readonly CsrfTarget[],
  run: CsrfRun,
): Promise<string[]> {
  const violations: string[] = [];
  for (const target of targets) {
    for (const variant of REFUSED_VARIANTS) {
      for (const withSession of [true, false]) {
        const res = await send({
          method: target.method,
          path: target.path,
          headers: {
            ...(withSession ? { cookie: run.ctx.cookie } : {}),
            ...variant.headers(run.trustedOrigin),
          },
          body: target.body(run.ctx),
          from: run.nextAddress(),
        });
        const where = `${target.label} [${variant.id}] ${withSession ? 'with a session' : 'no session'}`;
        const fixed = JSON.stringify({
          error: { code: 'csrf_rejected', requestId: res.headers['x-request-id'] },
        });
        if (res.status !== 403)
          violations.push(`${where}: expected 403, got ${String(res.status)}`);
        else if (res.text !== fixed)
          violations.push(`${where}: expected the fixed envelope, got ${res.text}`);
        else if (res.setCookie.length > 0) violations.push(`${where}: a 403 that sets a cookie`);
      }
    }
  }
  return violations;
}
