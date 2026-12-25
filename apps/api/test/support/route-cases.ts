import { randomBytes } from 'node:crypto';

import { PERMISSIONS } from '@driftguard/core';

import { freshId, snapshotByUrl } from '../../../../packages/db/test/harness/owner-url.js';
import { TABLES } from '../../../../packages/db/test/harness/tables.js';
import type { FixtureKind, RouteDef, RouteTable } from '../../src/http/define-route.js';
import type { Actor, Actors, OrgFixture } from './actors.js';
import type { HttpResult } from './http.js';
import type { Stack } from './stack.js';

/**
 * Owner-role snapshot (row count + md5 of every row) of every tenant table plus the identity tables a read could
 * disturb. `auth_sessions` is in the list for LIVE sessions (our routes no longer slide them: probe P-B3, ADR 0017
 * item 19); a suite that sends an EXPIRED cookie would delete that row and must not use this snapshot.
 */
export const SNAPSHOT_TABLES: readonly string[] = [
  ...TABLES,
  'auth_users',
  'auth_accounts',
  'auth_verifications',
  'auth_sessions',
];

export const snapshot = (stack: Stack) => snapshotByUrl(stack.db.ownerUrl, SNAPSHOT_TABLES);

export type CaseKind = 'unauthenticated' | 'foreign-org' | 'malformed-org' | 'mixed-id' | 'own';

export interface CaseRequest {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

export interface TenantCase {
  readonly kind: CaseKind;
  readonly def: RouteDef;
  readonly label: string;
  /** The org the acting user belongs to (the unauthenticated cases use it only to pick fixtures). */
  readonly home: 'A' | 'B';
  /** `undefined`: no session. */
  readonly actor: Actor | undefined;
  readonly request: CaseRequest;
  /** Same actor, an id that exists nowhere: the response the case's 404 must be indistinguishable from. */
  readonly baseline: CaseRequest | undefined;
}

export interface MatrixCase {
  readonly def: RouteDef;
  readonly label: string;
  readonly org: OrgFixture;
  readonly actor: Actor;
  /** Fixtures filled in. Non-GET carries `INVALID_BODY`. */
  readonly request: CaseRequest;
  /** Non-GET only: the same request with a body the route accepts (a fresh body per case). */
  readonly validRequest: CaseRequest | undefined;
}

/** Rejected by every strict body schema (an unknown key), whatever the schema. */
export const INVALID_BODY: unknown = { __n03_invalid__: true };

/**
 * What a VALID request to a non-GET route must do, written by hand from the spec and the intended behaviour, never from
 * what a run printed: the body (a factory, because a unique slug is needed per call), the success status, the rows
 * the request must add per table, and the audit events it must add per action. N03 compares the owner-role snapshot with
 * these numbers by EXACT equality. A non-GET route with no entry fails `validRequestFor`, so a route added in 2c cannot be
 * skipped silently. The generated mixed-id case needs a valid body too: the body is parsed BEFORE the child lookup, so
 * an invalid one would answer 400 and never reach the lookup it is meant to test.
 */
export interface ValidRequest {
  readonly body: () => unknown;
  readonly status: number;
  /** Rows added per table by ONE successful call. A table not listed must not change at all (rows and md5). */
  readonly writes: Readonly<Record<string, number>>;
  /** Audit events added per action by ONE successful call. */
  readonly auditActions: Readonly<Record<string, number>>;
}

export const VALID_REQUESTS: Readonly<Record<string, ValidRequest>> = {
  'PATCH /api/orgs/:orgId/probe-projects/:projectId': {
    body: () => ({ name: 'Renamed by a probe' }),
    status: 200,
    // The probe route writes nothing (probe-routes.ts).
    writes: {},
    auditActions: {},
  },
  // Spec N08: "a successful create yields exactly one org, one owner membership, two audit rows". Spec §3.4 and §7:
  // the rows are the `orgs` insert, the owner `memberships` insert, and one `audit_events` row each for `org.created`
  // and `member.added`. Written before any run; not taken from output.
  'POST /api/orgs': {
    body: () => ({ slug: `generated-${randomBytes(6).toString('hex')}`, name: 'Generated org' }),
    status: 201,
    writes: { orgs: 1, memberships: 1, audit_events: 2 },
    auditActions: { 'org.created': 1, 'member.added': 1 },
  },
};

export function validRequestFor(def: RouteDef): ValidRequest | undefined {
  if (def.method === 'GET') return undefined;
  const key = `${def.method} ${def.path}`;
  const found = Object.hasOwn(VALID_REQUESTS, key) ? VALID_REQUESTS[key] : undefined;
  if (found === undefined) {
    throw new Error(
      `no valid request registered for ${key}: add it to VALID_REQUESTS in route-cases.ts`,
    );
  }
  return found;
}

/** A body the route accepts (fresh each call for routes that need a unique value). */
export function validBodyFor(def: RouteDef): unknown {
  return validRequestFor(def)?.body();
}

/**
 * Requests each user sends to each rate-limited route in N03: every matrix case sends its request and, for a write,
 * its valid twin. Counted per (route, user) so a unit test can prove the generated suite stays below the limit and a
 * 429 can never hide the status a case expects.
 */
export function matrixLimiterBudget(
  routes: RouteTable,
  actors: Actors,
): { route: string; userId: string; requests: number; max: number }[] {
  const counts = new Map<
    string,
    { route: string; userId: string; requests: number; max: number }
  >();
  for (const c of matrixCases(routes, actors)) {
    if (c.def.rateLimit === undefined) continue;
    const key = `${c.def.method} ${c.def.path}|${c.actor.userId}`;
    const entry = counts.get(key) ?? {
      route: `${c.def.method} ${c.def.path}`,
      userId: c.actor.userId,
      requests: 0,
      max: c.def.rateLimit.max,
    };
    entry.requests += c.validRequest === undefined ? 1 : 2;
    counts.set(key, entry);
  }
  return [...counts.values()];
}

/** Ids that exist nowhere, one per fixture kind (a `Record` over the kinds: a new kind does not compile until it is here). */
function nowhere(): Record<FixtureKind, string> {
  return { project: freshId() };
}

/** Fills `:orgId` and every declared parameter from `ids`. A kind with no id is an error, never a silent skip. */
export function fillPath(
  def: RouteDef,
  orgId: string,
  ids: Partial<Record<FixtureKind, string>>,
): string {
  return def.path
    .split('/')
    .map((segment) => {
      if (!segment.startsWith(':')) return segment;
      const name = segment.slice(1);
      if (name === 'orgId') return orgId;
      const kind = def.params[name];
      const id = kind === undefined ? undefined : ids[kind];
      if (kind === undefined || id === undefined) {
        throw new Error(`no fixture id for parameter :${name} of ${def.method} ${def.path}`);
      }
      return id;
    })
    .join('/');
}

/**
 * N01 / N15 / N17 / path-variant cases for every ORG route. Actors are the roles that hold the route's action (read
 * from the matrix DATA, not through `can()`): a write route answers a viewer 403 before it looks at any id, which is
 * N03's business, not the cross-tenant suite's. Each side runs from org A to org B and from org B to org A.
 */
export function tenantCases(routes: RouteTable, actors: Actors): TenantCase[] {
  const out: TenantCase[] = [];
  const sides = [
    { home: actors.A, other: actors.B },
    { home: actors.B, other: actors.A },
  ] as const;
  for (const def of routes) {
    if (def.scope !== 'org') continue;
    const body = validBodyFor(def);
    const request = (path: string): CaseRequest => ({ method: def.method, path, body });
    const hasChild = Object.keys(def.params).length > 0;
    for (const { home, other } of sides) {
      const add = (
        kind: CaseKind,
        actor: Actor | undefined,
        req: CaseRequest,
        baseline: CaseRequest | undefined,
      ): void => {
        out.push({
          kind,
          def,
          home: home.label,
          actor,
          request: req,
          baseline,
          label: `${def.method} ${def.path} [${kind}] ${actor?.role ?? 'no session'} of ${home.label}`,
        });
      };
      add(
        'unauthenticated',
        undefined,
        request(fillPath(def, home.orgId, home.fixtures)),
        undefined,
      );
      for (const role of PERMISSIONS[def.action]) {
        const actor = home.users[role];
        const gone = (): CaseRequest => request(fillPath(def, freshId(), nowhere()));
        add('foreign-org', actor, request(fillPath(def, other.orgId, other.fixtures)), gone());
        add('malformed-org', actor, request(fillPath(def, 'not-a-uuid', nowhere())), gone());
        if (hasChild) {
          add(
            'mixed-id',
            actor,
            request(fillPath(def, home.orgId, other.fixtures)),
            request(fillPath(def, home.orgId, nowhere())),
          );
        }
        add('own', actor, request(fillPath(def, home.orgId, home.fixtures)), undefined);
      }
    }
  }
  return out;
}

/** N03 cases: every route (self routes included) x both orgs x all four roles, fixtures from the caller's own org. */
export function matrixCases(routes: RouteTable, actors: Actors): MatrixCase[] {
  const out: MatrixCase[] = [];
  for (const def of routes) {
    for (const org of [actors.A, actors.B]) {
      for (const [role, actor] of Object.entries(org.users) as [
        keyof OrgFixture['users'],
        Actor,
      ][]) {
        const path = def.scope === 'org' ? fillPath(def, org.orgId, org.fixtures) : def.path;
        const write = def.method !== 'GET';
        out.push({
          def,
          org,
          actor,
          label: `${def.method} ${def.path} as ${role} of ${org.label}`,
          request: { method: def.method, path, body: write ? INVALID_BODY : undefined },
          validRequest: write ? { method: def.method, path, body: validBodyFor(def) } : undefined,
        });
      }
    }
  }
  return out;
}

export interface Comparison {
  readonly same: boolean;
  readonly differences: readonly string[];
}

/**
 * Headers that legitimately differ between two requests: the request id, the date, and the ETag Express derives from a
 * body that CONTAINS the request id. Every other header, name and value, is compared.
 */
const MASKED_HEADERS: ReadonlySet<string> = new Set(['x-request-id', 'date', 'etag']);

function comparableHeaders(res: HttpResult): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of Object.keys(res.headers).sort()) {
    if (MASKED_HEADERS.has(name)) continue;
    const value = res.headers[name];
    out[name] = Array.isArray(value) ? value.join(', ') : (value ?? '');
  }
  return out;
}

function maskedBody(res: HttpResult): string {
  try {
    const parsed: unknown = JSON.parse(res.text);
    if (typeof parsed === 'object' && parsed !== null && 'error' in parsed) {
      const error = parsed.error;
      if (typeof error === 'object' && error !== null && 'requestId' in error) {
        return JSON.stringify({ ...parsed, error: { ...error, requestId: '<requestId>' } });
      }
    }
    return JSON.stringify(parsed);
  } catch {
    return res.text;
  }
}

/** Status, body (request id masked) and headers (see MASKED_HEADERS). `differences` says what differs, never the values of ids. */
export function sameResponse(a: HttpResult, b: HttpResult): Comparison {
  const differences: string[] = [];
  if (a.status !== b.status) differences.push(`status ${String(a.status)} vs ${String(b.status)}`);
  if (maskedBody(a) !== maskedBody(b))
    differences.push(`body ${maskedBody(a)} vs ${maskedBody(b)}`);
  const ha = comparableHeaders(a);
  const hb = comparableHeaders(b);
  for (const name of new Set([...Object.keys(ha), ...Object.keys(hb)])) {
    if (ha[name] !== hb[name]) {
      differences.push(`header ${name}: ${ha[name] ?? '(absent)'} vs ${hb[name] ?? '(absent)'}`);
    }
  }
  return { same: differences.length === 0, differences };
}

/**
 * The one request helper of the GENERATED suites. A 429 here is a failure, never an expected status: a rate limiter
 * that answered would hide the status the case is about (a 429 is not 400, 403 or 201). Tests that provoke a 429 on
 * purpose (n08, n16-org) send with `stack.json` directly.
 */
export async function perform(
  stack: Stack,
  request: CaseRequest,
  actor: Actor | undefined,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<HttpResult> {
  const headers = { ...(actor === undefined ? {} : { cookie: actor.cookie }), ...extraHeaders };
  const from = actor?.address;
  const res =
    request.method === 'GET'
      ? await stack.request({
          path: request.path,
          headers,
          ...(from === undefined ? {} : { from }),
        })
      : await stack.json(request.method, request.path, request.body, {
          headers,
          ...(from === undefined ? {} : { from }),
        });
  if (res.status === 429) {
    throw new Error(
      `rate limiter answered 429 inside a generated suite: ${request.method} ${request.path}`,
    );
  }
  return res;
}
