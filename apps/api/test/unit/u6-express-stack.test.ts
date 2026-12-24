import http from 'node:http';

import express from 'express';
import type { Express, RequestHandler } from 'express';
import { describe, expect, it } from 'vitest';

import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/logging/logger.js';
import { captureLogs } from '../support/capture.js';
import { recordProbe } from '../support/probe-log.js';

/**
 * U6 (M2 spec §0, N10): the shape of Express 5.3.0's private router stack. The route enumerator reads these fields,
 * so every one of them is observed here first. Each probe prints what it saw through `recordProbe`; the results
 * document quotes that output. Assertions are the facts the enumerator relies on.
 */

const TAG = Symbol('probe-tag');
/** The lower-case method names Express registers for `app.all`: Node's own list. */
const METHODS = http.METHODS.map((m) => m.toLowerCase());

function asRecord(value: unknown): Record<string, unknown> {
  // Routers and handlers are functions that carry properties: `typeof` is 'function' for them.
  return (typeof value === 'object' || typeof value === 'function') && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function stackOf(app: Express): unknown[] {
  const router = asRecord(app).router;
  const stack = asRecord(router).stack;
  return Array.isArray(stack) ? (stack as unknown[]) : [];
}

function describeLayer(layer: unknown): Record<string, unknown> {
  const l = asRecord(layer);
  const route = asRecord(l.route);
  const inner = Array.isArray(route.stack) ? (route.stack as unknown[]) : undefined;
  return {
    keys: Object.keys(l).sort(),
    name: l.name,
    hasRoute: l.route !== undefined,
    routePath: route.path,
    routeMethods: l.route === undefined ? undefined : route.methods,
    routeStackLength: inner?.length,
    routeStackNames: inner?.map((s) => asRecord(s).name),
    handleType: typeof l.handle,
    handleArity: typeof l.handle === 'function' ? (l.handle as () => void).length : undefined,
    handleHasStack: Array.isArray(asRecord(l.handle).stack),
    tagSurvives: asRecord(l.handle)[TAG as unknown as string] === true,
  };
}

const tagged = <F extends (...args: never[]) => unknown>(fn: F): F => {
  (fn as unknown as Record<symbol, unknown>)[TAG] = true;
  return fn;
};

describe('U6: Express 5.3.0 router stack shape', () => {
  it('app.router.stack exists and lists app.use / app.get / app.all / error handler layers in mount order', () => {
    const app = express();
    const mw: RequestHandler = tagged((_req, _res, next) => {
      next();
    });
    const get: RequestHandler = tagged((_req, res) => {
      res.end();
    });
    const all: RequestHandler = tagged((_req, res) => {
      res.end();
    });
    const err = tagged((e: unknown, _req: unknown, _res: unknown, next: (e: unknown) => void) => {
      next(e);
    });
    app.use(mw);
    app.get('/a/:id', get);
    app.all('/b/*splat', mw, all);
    app.post('/c', get);
    app.use(err as unknown as express.ErrorRequestHandler);

    const layers = stackOf(app);
    const described = layers.map(describeLayer);
    recordProbe('U6.plain-stack', described);

    // Express registers no layer of its own on an app that has only ours: that is the vacuity premise of N10 (d).
    expect(layers.length).toBe(5);
    expect(described.map((d) => d.hasRoute)).toEqual([false, true, true, true, false]);
    expect(described[1]).toMatchObject({ routePath: '/a/:id', routeStackLength: 1 });
    // `app.all` repeats the handler chain once per HTTP method: 35 methods x 2 handlers. The enumerator dedupes by
    // function identity, so the chain it compares is [mw, all].
    expect(described[2]).toMatchObject({
      routePath: '/b/*splat',
      routeStackLength: METHODS.length * 2,
    });
    // A route layer's own `handle` is Express's function, not ours: the tag is read from `route.stack[i].handle`.
    expect(described[1]).toMatchObject({ tagSurvives: false, routeStackLength: 1 });
    // The handler function objects are the ones we passed: a Symbol tag set on them is readable on the layer.
    expect(described[0]).toMatchObject({ tagSurvives: true, handleArity: 3 });
    expect(described[4]).toMatchObject({ tagSurvives: true, handleArity: 4 });
  });

  it('route layers: methods object, app.all is marked, route.stack handlers are the original functions', () => {
    const app = express();
    const h: RequestHandler = tagged((_req, res) => {
      res.end();
    });
    app.get('/g', h);
    app.all('/x', h);
    const [getLayer, allLayer] = stackOf(app).map((l) => asRecord(l));
    const getRoute = asRecord(getLayer?.route);
    const allRoute = asRecord(allLayer?.route);
    recordProbe('U6.methods', { get: getRoute.methods, all: allRoute.methods });
    expect(getRoute.methods).toEqual({ get: true });
    // `app.all` is not marked: it is a route whose methods map holds EVERY method Node knows.
    expect(Object.keys(asRecord(allRoute.methods)).sort()).toEqual([...METHODS].sort());
    const innerHandle = asRecord((getRoute.stack as unknown[])[0]).handle;
    expect(innerHandle).toBe(h);
    expect(asRecord(innerHandle)[TAG as unknown as string]).toBe(true);
  });

  it('a nested router appears as ONE non-route layer whose handle carries its own stack (why N10 treats it as a failure)', () => {
    const app = express();
    const router = express.Router();
    router.get('/inner', (_req, res) => {
      res.end();
    });
    app.use('/prefix', router);
    const [layer] = stackOf(app);
    const d = describeLayer(layer);
    recordProbe('U6.nested-router', { ...d, path: asRecord(layer).path });
    expect(d.hasRoute).toBe(false);
    expect(d.handleHasStack).toBe(true);
  });

  it('the production app factory: layer shape, order and the auth mount handler chain', () => {
    const logs = captureLogs();
    const app = createApp({
      auth: {
        handler: () => Promise.resolve(),
        resolvePrincipal: () => Promise.resolve(null),
      },
      db: {
        withMember: () => Promise.reject(new Error('unused')),
        createOrgWithOwner: () => Promise.reject(new Error('unused')),
      },
      routes: [],
      logger: createLogger({ level: 'silent', destination: logs }),
      config: { trustedOrigins: ['http://localhost:3000'], trustProxyHops: 0 },
    });
    const described = stackOf(app).map(describeLayer);
    recordProbe('U6.createApp-stack', described);
    expect(described.length).toBeGreaterThan(5);
    // Order of §5.1: request id, client address, request log, the auth mount (a ROUTE layer), then the rest.
    expect(described[3]).toMatchObject({ hasRoute: true, routePath: '/api/auth/*splat' });
    // The CSRF guard sits INSIDE the auth mount's own handler chain: allowlist, guard, Better Auth handler. The raw
    // route stack repeats that chain once per method (3 handlers x 35 methods); deduped it is exactly three.
    expect(described[3]?.routeStackLength).toBe(METHODS.length * 3);
    const mount = asRecord(stackOf(app)[3]);
    const chain = (asRecord(mount.route).stack as unknown[]).map((s) => asRecord(s).handle);
    expect(new Set(chain).size).toBe(3);
  });

  it('a layer added by Express itself is absent: `app.use(express.json())` is one layer named jsonParser', () => {
    const app = express();
    app.use(express.json());
    const [layer] = stackOf(app);
    recordProbe('U6.json-layer', describeLayer(layer));
    expect(stackOf(app).length).toBe(1);
    expect(asRecord(layer).name).toBe('jsonParser');
  });
});
