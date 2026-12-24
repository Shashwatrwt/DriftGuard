import http from 'node:http';

import type { Express } from 'express';

import { INFRA_NAMES, infraNameOf, routeDefOf } from '../../src/http/define-route.js';
import type { RouteDef, RouteTable } from '../../src/http/define-route.js';

/**
 * N10: walks the LIVE Express stack (not the registry) and reports everything that is not accounted for. Express's
 * router internals are private (U6, docs/results/m2b2-b-1-probes.md): the fields read here are the ones U6 observed
 * on 5.3.0, each narrowed from `unknown`. A version bump that moves them makes (d) or the canaries fail loudly.
 */

const METHODS = http.METHODS.map((method) => method.toLowerCase());

/** The exact order of spec §5.1 / ADR 0017. Routes sit between HEAD and TAIL, in the order of `ROUTES`. */
export const EXPECTED_HEAD = [
  'infra:requestId',
  'infra:clientIp',
  'infra:requestLogger',
  'mount:/api/auth/*splat',
  'infra:jsonBody',
  'infra:csrfGuard',
] as const;
export const EXPECTED_TAIL = ['infra:notFound', 'infra:errorHandler'] as const;
/** Handler chain INSIDE the auth mount: the CSRF guard must run before Better Auth. */
export const AUTH_MOUNT_CHAIN = ['authAllowlist', 'csrfGuard', 'authHandler'] as const;
export const AUTH_MOUNT_PATH = '/api/auth/*splat';

export interface LiveRoute {
  readonly method: string;
  readonly path: string;
  readonly isAuthMount: boolean;
  readonly def: RouteDef | undefined;
}

export interface StackReport {
  /** One descriptor per layer, in mount order. */
  readonly layers: readonly string[];
  /** Every route layer, including untagged ones. */
  readonly routes: readonly LiveRoute[];
  /** Empty when the stack is exactly what the registry says. */
  readonly problems: readonly string[];
}

function asRecord(value: unknown): Record<string, unknown> {
  return (typeof value === 'object' || typeof value === 'function') && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? (value as unknown[]) : [];
}

/** `app.all` repeats its handler chain once per method; the chain is the distinct handlers, in order. */
function chainOf(route: Record<string, unknown>): unknown[] {
  const chain: unknown[] = [];
  for (const entry of asArray(route.stack)) {
    const handle = asRecord(entry).handle;
    if (!chain.includes(handle)) chain.push(handle);
  }
  return chain;
}

export function checkStack(app: Express, routes: RouteTable): StackReport {
  const stack = asArray(asRecord(asRecord(app).router).stack);
  const problems: string[] = [];
  const layers: string[] = [];
  const live: LiveRoute[] = [];
  const registered: RouteDef[] = [];

  for (const layer of stack) {
    const l = asRecord(layer);
    if (l.route !== undefined) {
      const route = asRecord(l.route);
      const path = typeof route.path === 'string' ? route.path : '?';
      const methods = Object.keys(asRecord(route.methods));
      const chain = chainOf(route);
      const names = chain.map(infraNameOf);
      const allMethods = METHODS.every((m) => methods.includes(m));
      const label = allMethods ? 'ALL' : methods.join(',').toUpperCase();

      if (allMethods && path === AUTH_MOUNT_PATH) {
        const ok =
          names.length === AUTH_MOUNT_CHAIN.length &&
          AUTH_MOUNT_CHAIN.every((n, i) => names[i] === n);
        if (!ok)
          problems.push(
            `(c) the auth mount's handler chain is [${names.join(', ')}], not [${AUTH_MOUNT_CHAIN.join(', ')}]`,
          );
        layers.push(`mount:${path}`);
        live.push({ method: 'ALL', path, isAuthMount: true, def: undefined });
        continue;
      }
      const def = chain.length === 1 ? routeDefOf(chain[0]) : undefined;
      if (def === undefined) {
        problems.push(`(a) untagged route ${label} ${path}: not declared through defineRoute`);
        layers.push(`route:untagged ${label} ${path}`);
        live.push({ method: label, path, isAuthMount: false, def: undefined });
        continue;
      }
      layers.push(`route:${def.method} ${def.path}`);
      live.push({ method: label, path, isAuthMount: false, def });
      if (methods.length !== 1 || methods[0] !== def.method.toLowerCase() || def.path !== path) {
        problems.push(
          `(a) route ${label} ${path} does not match its declaration ${def.method} ${def.path}`,
        );
      } else if (!routes.includes(def)) {
        problems.push(`(a) live route ${def.method} ${def.path} is not in ROUTES`);
      } else {
        registered.push(def);
      }
      continue;
    }
    const handle = l.handle;
    const name = infraNameOf(handle);
    if (name !== undefined && (INFRA_NAMES as readonly string[]).includes(name)) {
      layers.push(`infra:${name}`);
    } else if (Array.isArray(asRecord(handle).stack)) {
      problems.push('(c) a nested router is mounted: its routes are invisible to the registry');
      layers.push('router');
    } else {
      problems.push(
        `(c) unclassified layer named ${typeof l.name === 'string' ? l.name : '?'}: not an infra() layer`,
      );
      layers.push('unclassified');
    }
  }

  for (const def of routes) {
    if (!registered.includes(def))
      problems.push(`(b) ROUTES entry ${def.method} ${def.path} has no live route`);
  }
  if (registered.length === 0)
    problems.push('(d) no registry route found on the live stack (vacuous check)');

  const expected = [
    ...EXPECTED_HEAD,
    ...routes.map((def) => `route:${def.method} ${def.path}`),
    ...EXPECTED_TAIL,
  ];
  if (expected.length !== layers.length || expected.some((value, i) => value !== layers[i])) {
    problems.push(
      `(order) expected [${expected.join(' | ')}] but the stack is [${layers.join(' | ')}]`,
    );
  }
  return { layers, routes: live, problems };
}
