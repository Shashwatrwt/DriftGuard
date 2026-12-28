import { PERMISSIONS, SELF_ACTIONS } from '@driftguard/core';
import type { Action, AuditAction, OrgAction, Principal, SelfAction } from '@driftguard/core';
import { ValidationError } from '@driftguard/db';
import type { Database, MemberContext, MemberRepos } from '@driftguard/db';
import type { Express, Request, RequestHandler } from 'express';
import type { z } from 'zod';

import { mapRepoError, sendError } from './errors.js';
import { SlidingLogLimiter } from './rate-limit.js';
import type { RateLimitPolicy } from './rate-limit.js';

export type { RateLimitPolicy } from './rate-limit.js';

/**
 * What a route may use of the database. `withTenant` is deliberately absent (spec §4.1, T12): a route reaches tenant
 * data through `withMember` (membership and `can()` first) and creates orgs through `createOrgWithOwner`. This is the
 * TYPE layer; `compose.ts` builds the object with exactly these two keys (RUNTIME layer); lint bans the name
 * `withTenant` in `src` (SYNTAX layer); N10 is the backstop. See ADR 0017.
 */
export type ApiDatabase = Pick<Database, 'withMember' | 'createOrgWithOwner'>;

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** What a generated test must create to fill an extra path parameter. Extended by the slice that adds the route. */
export type FixtureKind = 'project' | 'member';

export interface RouteResult {
  readonly status: number;
  readonly body: unknown;
}

type BodyOf<S> = S extends z.ZodType ? z.output<S> : undefined;

interface RouteBase<S extends z.ZodType | undefined> {
  readonly method: HttpMethod;
  readonly path: string;
  /** A strict object schema. Required on POST/PATCH/DELETE, forbidden on GET. */
  readonly body?: S;
  /** Required on every non-GET route, in every scope (no exceptions). */
  readonly audit?: AuditAction;
}

export interface SelfRouteInput<S extends z.ZodType | undefined = undefined> extends RouteBase<S> {
  readonly scope: 'self';
  readonly action: SelfAction;
  /**
   * A declaration flag, NOT a matrix row (I2): the caller's own account must have a verified email. Checked by the
   * pipeline before the limiter and before the body is parsed; refused with 403 `email_unverified`. Only `org:create`
   * uses it (ADR 0016, pinned by a test).
   */
  readonly requireVerifiedEmail?: true;
  /**
   * Per-user limit on attempts that reach the handler, in the route pipeline after authentication (key = user id).
   * Every non-GET self route declares one (checked over `ROUTES` by a test).
   */
  readonly rateLimit?: RateLimitPolicy;
  readonly run: (
    call: { readonly principal: Principal; readonly body: BodyOf<S> },
    deps: Pick<ApiDatabase, 'createOrgWithOwner'>,
  ) => Promise<RouteResult>;
}

export interface OrgRouteInput<S extends z.ZodType | undefined = undefined> extends RouteBase<S> {
  readonly scope: 'org';
  readonly action: OrgAction;
  /** One fixture kind for every path parameter other than `:orgId`. */
  readonly params?: Readonly<Record<string, FixtureKind>>;
  readonly run: (
    call: {
      readonly principal: Principal;
      readonly params: Readonly<Record<string, string>>;
      readonly body: BodyOf<S>;
    },
    repos: MemberRepos,
    member: MemberContext,
  ) => Promise<RouteResult>;
}

export interface ExecuteCall {
  readonly principal: Principal;
  readonly db: ApiDatabase;
  /** Only the parameters the route declared, plus `orgId` for an org route. */
  readonly params: Readonly<Record<string, string>>;
  /** `req.body` as the JSON parser left it: untrusted until the route's schema has parsed it. */
  readonly rawBody: unknown;
}

/** Type-erased declaration: everything the registry, the pipeline and the generated suites need. */
export interface RouteDef {
  readonly method: HttpMethod;
  readonly path: string;
  readonly scope: 'self' | 'org';
  readonly action: Action;
  readonly audit: AuditAction | undefined;
  readonly params: Readonly<Record<string, FixtureKind>>;
  readonly hasBody: boolean;
  /** The declared body schema (`undefined` on a GET). Read by the generated strictness tripwire; the pipeline parses with the closure copy. */
  readonly body: z.ZodType | undefined;
  readonly requireVerifiedEmail: boolean;
  readonly rateLimit: RateLimitPolicy | undefined;
  readonly execute: (call: ExecuteCall) => Promise<RouteResult>;
}

export type RouteTable = readonly RouteDef[];

// -- tags -----------------------------------------------------------------------------------------------------------

const INFRA = Symbol('driftguard.infra');
const ROUTE_DEF = Symbol('driftguard.routeDef');

/** Every non-route layer of the app must carry one of these names (N10), in the order listed in the ADR. */
export const INFRA_NAMES = [
  'requestId',
  'clientIp',
  'requestLogger',
  'authAllowlist',
  'csrfGuard',
  'authHandler',
  'jsonBody',
  'notFound',
  'errorHandler',
] as const;
export type InfraName = (typeof INFRA_NAMES)[number];

/** Marks a layer function as deliberate infrastructure. Tags in place and returns the same function. */
export function infra<F extends object>(name: InfraName, fn: F): F {
  const existing: unknown = Reflect.get(fn, INFRA);
  if (existing === undefined) Object.defineProperty(fn, INFRA, { value: name });
  else if (existing !== name) {
    throw new Error(
      `infra: this function is already tagged ${typeof existing === 'string' ? existing : 'differently'}, not ${name}`,
    );
  }
  return fn;
}

export function infraNameOf(fn: unknown): string | undefined {
  if (typeof fn !== 'function') return undefined;
  const value: unknown = Reflect.get(fn, INFRA);
  return typeof value === 'string' ? value : undefined;
}

export function routeDefOf(fn: unknown): RouteDef | undefined {
  if (typeof fn !== 'function') return undefined;
  const value: unknown = Reflect.get(fn, ROUTE_DEF);
  return isRouteDef(value) ? value : undefined;
}

function isRouteDef(value: unknown): value is RouteDef {
  return typeof value === 'object' && value !== null && 'execute' in value && 'path' in value;
}

// -- definition-time rules ------------------------------------------------------------------------------------------

const PATH = /^\/api(\/[a-z0-9-]+|\/:[A-Za-z][A-Za-z0-9]*)+$/;
const PARAM = /:([A-Za-z][A-Za-z0-9]*)/g;
const WRITE_METHODS: ReadonlySet<string> = new Set(['POST', 'PATCH', 'DELETE']);
const UNKNOWN_KEY = '__dg_unknown_key__';
const SELF: ReadonlySet<string> = new Set(SELF_ACTIONS);

function fail(method: string, path: string, reason: string): never {
  throw new Error(`defineRoute ${method} ${path}: ${reason}`);
}

/**
 * Strictness is checked by behaviour, not by reading Zod internals: a strict object rejects a key it does not know
 * with an `unrecognized_keys` issue. `z.object` (strips), `.loose()`, `.passthrough()` and non-objects all fail this.
 * LIMIT: only the TOP level is probed here. A nested object that strips unknown keys passes this check; the nested
 * levels are covered by the generated tripwire `test/unit/body-strictness.test.ts` (ADR 0017, M2b-2b-3b), which walks
 * every declared body schema and fails closed. That tripwire is a test, not a definition-time rule.
 */
function isStrictAtTopLevel(schema: z.ZodType): boolean {
  const result = schema.safeParse({ [UNKNOWN_KEY]: true });
  return !result.success && result.error.issues.some((issue) => issue.code === 'unrecognized_keys');
}

/** A policy a limiter can honour: whole numbers, at least one attempt, a window of at least one second. */
function checkPolicy(method: string, path: string, policy: RateLimitPolicy): void {
  if (!Number.isSafeInteger(policy.max) || policy.max < 1) {
    fail(method, path, 'rateLimit.max must be a safe integer >= 1');
  }
  if (!Number.isSafeInteger(policy.windowMs) || policy.windowMs < 1000) {
    fail(method, path, 'rateLimit.windowMs must be a safe integer >= 1000');
  }
}

function parseBody(schema: z.ZodType | undefined, raw: unknown): unknown {
  if (schema === undefined) return undefined;
  const parsed = schema.safeParse(raw);
  // The issues are kept on the error for logs that want them; the response never echoes them (sendError).
  if (!parsed.success) throw new ValidationError('invalid body', parsed.error.issues);
  return parsed.data;
}

export function defineRoute<S extends z.ZodType | undefined = undefined>(
  input: SelfRouteInput<S> | OrgRouteInput<S>,
): RouteDef {
  const { method, path } = input;
  const action: string = input.action;
  if (!PATH.test(path))
    fail(method, path, 'path must be /api/ then lower-case segments or :params');
  if (!Object.hasOwn(PERMISSIONS, action)) fail(method, path, `unknown action ${action}`);
  const pathParams = [...path.matchAll(PARAM)].map((m) => m[1] ?? '');
  if (new Set(pathParams).size !== pathParams.length)
    fail(method, path, 'duplicate path parameter');

  if (method === 'GET') {
    if (!action.endsWith(':read'))
      fail(method, path, `a GET must declare a :read action, got ${action}`);
    if (input.body !== undefined) fail(method, path, 'a GET has no body');
    if (input.audit !== undefined)
      fail(method, path, 'a GET writes nothing, so it declares no audit action');
  } else {
    if (!WRITE_METHODS.has(method)) fail(method, path, 'unsupported method');
    if (input.audit === undefined)
      fail(method, path, 'every non-GET route declares an audit action');
    if (input.body === undefined) fail(method, path, 'a non-GET route needs a body schema');
    if (!isStrictAtTopLevel(input.body))
      fail(method, path, 'the body schema must be a strict object');
  }

  const schema: z.ZodType | undefined = input.body;
  const base = {
    method,
    path,
    audit: input.audit,
    hasBody: schema !== undefined,
    body: schema,
  } as const;

  if (input.scope === 'self') {
    if (!SELF.has(action)) fail(method, path, `a self route needs a self action, got ${action}`);
    if (pathParams.length > 0) fail(method, path, 'a self route has no path parameters');
    const policy = input.rateLimit;
    if (policy !== undefined) checkPolicy(method, path, policy);
    // The type says `true | undefined`; this is the runtime line of defence behind it (a `false` is a mistake).
    const flag: unknown = input.requireVerifiedEmail;
    if (flag !== undefined && flag !== true)
      fail(method, path, 'requireVerifiedEmail is true or absent');
    const { run } = input;
    return Object.freeze({
      ...base,
      requireVerifiedEmail: input.requireVerifiedEmail === true,
      rateLimit: policy === undefined ? undefined : Object.freeze({ ...policy }),
      scope: 'self' as const,
      action: input.action,
      params: Object.freeze({}),
      execute: (call: ExecuteCall) =>
        run(
          { principal: call.principal, body: parseBody(schema, call.rawBody) as BodyOf<S> },
          { createOrgWithOwner: call.db.createOrgWithOwner },
        ),
    });
  }

  // scope: 'org'
  const orgInput: object = input;
  if ('rateLimit' in orgInput || 'requireVerifiedEmail' in orgInput) {
    fail(method, path, 'rateLimit and requireVerifiedEmail belong to self routes only');
  }
  if (!(path === '/api/orgs/:orgId' || path.startsWith('/api/orgs/:orgId/'))) {
    fail(method, path, 'an org route path must begin /api/orgs/:orgId');
  }
  if (PERMISSIONS[input.action].length === 0) fail(method, path, `no role holds ${action}`);
  const extra = pathParams.filter((p) => p !== 'orgId');
  const declared = input.params ?? {};
  if (Object.hasOwn(declared, 'orgId'))
    fail(method, path, 'orgId is the path scope, not a fixture');
  for (const name of extra) {
    if (!Object.hasOwn(declared, name))
      fail(method, path, `path parameter :${name} has no fixture kind`);
  }
  for (const name of Object.keys(declared)) {
    if (!extra.includes(name)) fail(method, path, `declared parameter ${name} is not in the path`);
  }
  const { run } = input;
  return Object.freeze({
    ...base,
    requireVerifiedEmail: false,
    rateLimit: undefined,
    scope: 'org' as const,
    action: input.action,
    params: Object.freeze({ ...declared }),
    execute: (call: ExecuteCall) =>
      // orgId is `call.params.orgId`, taken from the PATH by the framework: nothing else is consulted (I3, N17).
      call.db.withMember(
        { userId: call.principal.userId, orgId: call.params.orgId ?? '', action: input.action },
        (repos, member) => {
          // Validation runs AFTER membership and `can()`: a denied caller learns nothing about the schema (§4.1).
          const body = parseBody(schema, call.rawBody) as BodyOf<S>;
          return run({ principal: call.principal, params: call.params, body }, repos, member);
        },
      ),
  });
}

export function buildRouteTable(defs: readonly RouteDef[]): RouteTable {
  const seen = new Set<string>();
  for (const def of defs) {
    const key = `${def.method} ${def.path}`;
    if (seen.has(key)) throw new Error(`duplicate route ${key}`);
    seen.add(key);
  }
  return Object.freeze([...defs]);
}

// -- mounting -------------------------------------------------------------------------------------------------------

export interface RouteDeps {
  readonly auth: { resolvePrincipal(headers: Request['headers']): Promise<Principal | null> };
  readonly db: ApiDatabase;
  /** Monotonic milliseconds for the per-route limiters. Tests inject one; the default is `performance.now`. */
  readonly now?: () => number;
}

/** What the pipeline decided: run result, a refusal before the handler (403 unverified, 429), or no session. */
type Outcome =
  | { readonly kind: 'ok'; readonly result: RouteResult }
  | {
      readonly kind: 'refused';
      readonly status: number;
      readonly code: string;
      readonly retryAfterSeconds?: number;
    }
  | { readonly kind: 'unauthenticated' };

/**
 * The ONLY code that mounts a route. One handler per declaration, mounted directly on the app (no nested routers),
 * tagged with its declaration so N10 can compare the live stack with the registry.
 *
 * Pipeline: authenticate (no principal: 401, nothing else runs) -> the declaration's own execution (self: parse body,
 * run; org: `withMember` = membership, `can()`, then parse and run, all in ONE transaction) -> the response is written
 * only after that transaction has committed, from the value it returned.
 */
export function registerRoutes(app: Express, routes: RouteTable, deps: RouteDeps): void {
  for (const def of routes) {
    // One limiter per declared route PER APP: nothing lives at module level, so two test stacks never share counts.
    const limiter =
      def.rateLimit === undefined
        ? undefined
        : new SlidingLogLimiter({
            ...def.rateLimit,
            ...(deps.now === undefined ? {} : { now: deps.now }),
          });
    const handler: RequestHandler = (req, res, next) => {
      serve(def, deps, limiter, req)
        .then((outcome) => {
          if (outcome.kind === 'unauthenticated') sendError(res, 401, 'unauthenticated');
          else if (outcome.kind === 'refused') {
            if (outcome.retryAfterSeconds !== undefined) {
              res.setHeader('Retry-After', String(outcome.retryAfterSeconds));
            }
            sendError(res, outcome.status, outcome.code);
          } else res.status(outcome.result.status).json(outcome.result.body);
        })
        .catch((error: unknown) => {
          const mapped = mapRepoError(error);
          if (mapped === undefined) next(error);
          else sendError(res, mapped.status, mapped.code);
        });
    };
    Object.defineProperty(handler, ROUTE_DEF, { value: def });
    mount(app, def, handler);
  }
}

async function serve(
  def: RouteDef,
  deps: RouteDeps,
  limiter: SlidingLogLimiter | undefined,
  req: Request,
): Promise<Outcome> {
  const principal = await deps.auth.resolvePrincipal(req.headers);
  if (principal === null) return { kind: 'unauthenticated' };
  // 1. The caller's own account: refused before any quota is spent and before the body is looked at (a 403 describes
  //    only the caller, so it reveals nothing about anyone else, T10).
  if (def.requireVerifiedEmail && !principal.emailVerified) {
    return { kind: 'refused', status: 403, code: 'email_unverified' };
  }
  // 2. The limiter: key = the user id (never an address or a session), charged here, BEFORE the body is parsed and
  //    before any database work, in one synchronous check-and-record. So 400 and 409 attempts count (the 409 is a
  //    slug-existence oracle), and a concurrent burst cannot pass the check before the first attempt is charged.
  if (limiter !== undefined) {
    const decision = limiter.attempt(principal.userId);
    if (!decision.allowed) {
      return {
        kind: 'refused',
        status: 429,
        code: 'rate_limited',
        retryAfterSeconds: decision.retryAfterSeconds,
      };
    }
  }
  const params: Record<string, string> = {};
  const live: Record<string, unknown> = req.params;
  for (const name of ['orgId', ...Object.keys(def.params)]) {
    const value = live[name];
    if (typeof value === 'string') params[name] = value;
  }
  const result = await def.execute({
    principal,
    db: deps.db,
    params,
    rawBody: def.method === 'GET' ? undefined : (req.body as unknown),
  });
  return { kind: 'ok', result };
}

function mount(app: Express, def: RouteDef, handler: RequestHandler): void {
  switch (def.method) {
    case 'GET':
      app.get(def.path, handler);
      return;
    case 'POST':
      app.post(def.path, handler);
      return;
    case 'PATCH':
      app.patch(def.path, handler);
      return;
    case 'DELETE':
      app.delete(def.path, handler);
      return;
  }
}
