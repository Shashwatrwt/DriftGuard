import { PERMISSIONS, SELF_ACTIONS } from '@driftguard/core';
import type { Action, AuditAction, OrgAction, Principal, SelfAction } from '@driftguard/core';
import { ValidationError } from '@driftguard/db';
import type { Database, MemberContext, TenantRepos } from '@driftguard/db';
import type { Express, Request, RequestHandler } from 'express';
import type { z } from 'zod';

import { mapRepoError, sendError } from './errors.js';

/**
 * What a route may use of the database. `withTenant` is deliberately absent (spec §4.1, T12): a route reaches tenant
 * data through `withMember` (membership and `can()` first) and creates orgs through `createOrgWithOwner`. This is the
 * TYPE layer; `compose.ts` builds the object with exactly these two keys (RUNTIME layer); lint bans the name
 * `withTenant` in `src` (SYNTAX layer); N10 is the backstop. See ADR 0017.
 */
export type ApiDatabase = Pick<Database, 'withMember' | 'createOrgWithOwner'>;

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

/** What a generated test must create to fill an extra path parameter. Extended by the slice that adds the route. */
export type FixtureKind = 'project';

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
    repos: TenantRepos,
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
 * LIMIT: only the TOP level is probed. A nested object that strips unknown keys passes; every real body schema needs
 * its own unknown-key test including nested keys (ADR 0017, "not established").
 */
function isStrictAtTopLevel(schema: z.ZodType): boolean {
  const result = schema.safeParse({ [UNKNOWN_KEY]: true });
  return !result.success && result.error.issues.some((issue) => issue.code === 'unrecognized_keys');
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
  const base = { method, path, audit: input.audit, hasBody: schema !== undefined } as const;

  if (input.scope === 'self') {
    if (!SELF.has(action)) fail(method, path, `a self route needs a self action, got ${action}`);
    if (pathParams.length > 0) fail(method, path, 'a self route has no path parameters');
    const { run } = input;
    return Object.freeze({
      ...base,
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
}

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
    const handler: RequestHandler = (req, res, next) => {
      serve(def, deps, req)
        .then((result) => {
          if (result === 'unauthenticated') sendError(res, 401, 'unauthenticated');
          else res.status(result.status).json(result.body);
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
  req: Request,
): Promise<RouteResult | 'unauthenticated'> {
  const principal = await deps.auth.resolvePrincipal(req.headers);
  if (principal === null) return 'unauthenticated';
  const params: Record<string, string> = {};
  const live: Record<string, unknown> = req.params;
  for (const name of ['orgId', ...Object.keys(def.params)]) {
    const value = live[name];
    if (typeof value === 'string') params[name] = value;
  }
  return def.execute({
    principal,
    db: deps.db,
    params,
    rawBody: def.method === 'GET' ? undefined : (req.body as unknown),
  });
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
