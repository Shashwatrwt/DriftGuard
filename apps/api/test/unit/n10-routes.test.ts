import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import type { ErrorRequestHandler, Express, RequestHandler } from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { buildServices } from '../../src/compose.js';
import type { Services } from '../../src/compose.js';
import { MemorySink } from '../../src/email/memory-sink.js';
import { defineRoute, infra, registerRoutes } from '../../src/http/define-route.js';
import type { RouteDeps } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { captureLogs, testConfig } from '../support/capture.js';
import { recordProbe } from '../support/probe-log.js';
import {
  BODY_LOG_PROBE_PATH,
  PROBE_ROUTES,
  mountBodyLoggingProbe,
  mountProbeRoutes,
} from '../support/probe-routes.js';
import {
  AUTH_MOUNT_CHAIN,
  EXPECTED_HEAD,
  EXPECTED_TAIL,
  checkStack,
} from '../support/route-enumerator.js';

/**
 * N10 (T13, spec §8): the route-declaration meta-test on the REAL Express stack. It walks what the production factory
 * built, not what the registry claims, and fails on: (a) a live route missing from the registry or not declared through
 * `defineRoute`, (b) a registry entry with no live route, (c) a layer that is not a tagged infra layer (a nested router
 * included), (d) no registry route at all (vacuity), and any deviation from the exact mount order. The canaries prove each
 * failure mode is reachable. Docker-free: pools connect lazily (probe P-B6 below).
 */

const open: Services[] = [];
function build(): { services: Services; logs: ReturnType<typeof captureLogs> } {
  const logs = captureLogs();
  const services = buildServices(
    testConfig({ databaseAuthUrl: 'postgres://placeholder@127.0.0.1:9/none' }),
    {
      emailSink: new MemorySink(),
      logDestination: logs,
    },
  );
  open.push(services);
  return { services, logs };
}
afterEach(async () => {
  while (open.length > 0) await open.pop()?.close();
});

const noop: RequestHandler = (_req, res) => {
  res.end();
};
const problemsOf = (app: Express, routes = ROUTES): string[] => [
  ...checkStack(app, routes).problems,
];
/** A fresh function each time: `infra()` tags in place, and one function cannot carry two names. */
const passThrough = (): RequestHandler => (_req, _res, next) => {
  next();
};

describe('probe P-B6: building the services needs no database', () => {
  it('no connection is attempted at construction (closed-port URLs), and close() resolves', async () => {
    const { services, logs } = build();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const poolErrors = logs.lines.filter((line) => /pool error|ECONNREFUSED/i.test(line));
    recordProbe('P-B6', {
      urls: 'both pools point at 127.0.0.1:9 (closed)',
      waitedMs: 300,
      poolErrorLines: poolErrors.length,
      logLines: logs.lines.length,
    });
    expect(poolErrors).toEqual([]);
    await expect(services.close()).resolves.toBeUndefined();
    open.length = 0;
  });
});

describe('N10 on the production stack', () => {
  it('the stack is clean: every layer accounted for, in the exact order of spec §5.1', () => {
    const { services } = build();
    const report = checkStack(services.app, ROUTES);
    expect(report.problems).toEqual([]);
    expect(report.layers).toEqual([
      ...EXPECTED_HEAD,
      ...ROUTES.map((def) => `route:${def.method} ${def.path}`),
      ...EXPECTED_TAIL,
    ]);
  });

  it('the live routes are exactly ROUTES (by identity), plus the one external mount; not vacuous', () => {
    const { services } = build();
    const live = checkStack(services.app, ROUTES).routes;
    const ours = live.filter((route) => !route.isAuthMount);
    expect(ours.length).toBeGreaterThanOrEqual(1);
    expect(ours.map((route) => route.def)).toEqual([...ROUTES]);
    for (const [i, route] of ours.entries()) expect(route.def).toBe(ROUTES[i]);
    expect(live.filter((route) => route.isAuthMount)).toHaveLength(1);
  });

  it('the CSRF guard runs BEFORE Better Auth: the auth mount chain is allowlist, guard, handler', () => {
    expect([...AUTH_MOUNT_CHAIN]).toEqual(['authAllowlist', 'csrfGuard', 'authHandler']);
    const { services } = build();
    // A clean report includes the chain check; the mini-app test below shows the check fails without the guard.
    expect(checkStack(services.app, ROUTES).problems).toEqual([]);
    expect(checkStack(services.app, ROUTES).layers[3]).toBe('mount:/api/auth/*splat');
  });

  it('routes receive a NEW object with exactly withMember and createOrgWithOwner (runtime layer of the withTenant ban)', () => {
    const { services } = build();
    expect(Object.keys(services.db).sort()).toEqual(['createOrgWithOwner', 'withMember']);
    expect(Reflect.get(services.db, 'withTenant')).toBeUndefined();
    expect(Reflect.get(services.db, 'close')).toBeUndefined();
  });
});

describe('N10 canaries: each failure mode is reachable (the check can fail)', () => {
  it('(a) a raw app.get on the production app is reported, and so is the order change', () => {
    const { services } = build();
    expect(problemsOf(services.app)).toEqual([]); // control: clean before the canary
    services.app.get('/__canary', noop);
    const problems = problemsOf(services.app);
    expect(problems.some((p) => p.startsWith('(a) untagged route GET /__canary'))).toBe(true);
    expect(problems.some((p) => p.startsWith('(order)'))).toBe(true);
  });

  it('(a) a raw route on the SAME method and path as a registry route is still untagged and reported', () => {
    const { services } = build();
    services.app.get('/api/me', noop);
    expect(
      problemsOf(services.app).some((p) => p.startsWith('(a) untagged route GET /api/me')),
    ).toBe(true);
  });

  it('(a) comparing against a registry that lacks a live route is reported (and vacuity with it)', () => {
    const { services } = build();
    const problems = problemsOf(services.app, []);
    expect(problems.some((p) => p.includes('live route GET /api/me is not in ROUTES'))).toBe(true);
    expect(problems.some((p) => p.startsWith('(d)'))).toBe(true);
  });

  it('(b) a registry entry with no live route is reported', () => {
    const { services } = build();
    const ghost = defineRoute({
      method: 'GET',
      path: '/api/ghost',
      scope: 'self',
      action: 'me:read',
      run: () => Promise.resolve({ status: 200, body: {} }),
    });
    const problems = problemsOf(services.app, [...ROUTES, ghost]);
    expect(
      problems.some((p) => p.startsWith('(b) ROUTES entry GET /api/ghost has no live route')),
    ).toBe(true);
  });

  it('(c) a nested router is reported, not recursed into', () => {
    const { services } = build();
    const router = express.Router();
    router.get('/inner', noop);
    services.app.use('/nested', router);
    expect(problemsOf(services.app).some((p) => p.startsWith('(c) a nested router'))).toBe(true);
  });

  it('(c) an untagged app.use layer is reported', () => {
    const { services } = build();
    services.app.use((_req, _res, next) => {
      next();
    });
    expect(problemsOf(services.app).some((p) => p.startsWith('(c) unclassified layer'))).toBe(true);
  });

  it('(c) a layer tagged with a name outside the allowlist is reported', () => {
    const { services } = build();
    services.app.use(infra('notAllowed' as never, passThrough()));
    expect(problemsOf(services.app).some((p) => p.startsWith('(c) unclassified layer'))).toBe(true);
  });

  it('(d) an app with no registry route is vacuous and reported', () => {
    expect(problemsOf(express(), []).some((p) => p.startsWith('(d)'))).toBe(true);
  });

  it('a raw route mounted through the test-only mountRoutes seam is caught too', () => {
    const logs = captureLogs();
    const services = buildServices(
      testConfig({ databaseAuthUrl: 'postgres://placeholder@127.0.0.1:9/none' }),
      {
        emailSink: new MemorySink(),
        logDestination: logs,
        mountRoutes: (app) => {
          app.get('/seam', noop);
        },
      },
    );
    open.push(services);
    expect(problemsOf(services.app).some((p) => p.startsWith('(a) untagged route GET /seam'))).toBe(
      true,
    );
  });
});

describe('N10: test-only probe routes never reach production', () => {
  const unused: RouteDeps = {
    auth: { resolvePrincipal: () => Promise.resolve(null) },
    db: {
      withMember: () => Promise.reject(new Error('unused')),
      createOrgWithOwner: () => Promise.reject(new Error('unused')),
    },
  };

  it('vacuity: there are probe routes to look for', () => {
    expect(PROBE_ROUTES.length).toBeGreaterThanOrEqual(2);
  });

  it('the production stack has none of them: not in ROUTES (by identity), not live, no probe path, report clean', () => {
    const { services } = build();
    const report = checkStack(services.app, ROUTES);
    expect(report.problems).toEqual([]);
    for (const probe of PROBE_ROUTES) {
      expect(ROUTES.includes(probe), `${probe.method} ${probe.path} is in ROUTES`).toBe(false);
      expect(
        report.routes.some((route) => route.def === probe),
        `${probe.method} ${probe.path} is live`,
      ).toBe(false);
      expect(
        report.routes.some((route) => route.path === probe.path),
        `a live route has the probe path ${probe.path}`,
      ).toBe(false);
      expect(report.layers).not.toContain(`route:${probe.method} ${probe.path}`);
    }
    expect(ROUTES.some((def) => def.path.includes('probe'))).toBe(false);
  });

  it('canary: mounted through the raw test seam, every probe route is reported by the enumerator', () => {
    const logs = captureLogs();
    const services = buildServices(
      testConfig({ databaseAuthUrl: 'postgres://placeholder@127.0.0.1:9/none' }),
      {
        emailSink: new MemorySink(),
        logDestination: logs,
        mountRoutes: (app) => {
          mountProbeRoutes(app, unused);
        },
      },
    );
    open.push(services);
    const problems = problemsOf(services.app);
    for (const probe of PROBE_ROUTES) {
      expect(
        problems.some((p) =>
          p.includes(`live route ${probe.method} ${probe.path} is not in ROUTES`),
        ),
        `${probe.method} ${probe.path} was not reported`,
      ).toBe(true);
    }
  });

  it('the N19 body-logging probe (a raw seam route) is not on the production stack', () => {
    const { services } = build();
    const report = checkStack(services.app, ROUTES);
    expect(report.problems).toEqual([]);
    expect(BODY_LOG_PROBE_PATH).toBe('/__probe/log-body'); // the path the checks below look for
    expect(report.routes.some((route) => route.path === BODY_LOG_PROBE_PATH)).toBe(false);
    expect(report.layers.some((layer) => layer.includes(BODY_LOG_PROBE_PATH))).toBe(false);
  });

  it('canary: mounted through the raw test seam, the body-logging probe is reported as an untagged route', () => {
    const logs = captureLogs();
    const services = buildServices(
      testConfig({ databaseAuthUrl: 'postgres://placeholder@127.0.0.1:9/none' }),
      {
        emailSink: new MemorySink(),
        logDestination: logs,
        mountRoutes: (app) => {
          mountBodyLoggingProbe(app, () => services.logger);
        },
      },
    );
    open.push(services);
    expect(
      problemsOf(services.app).some((p) =>
        p.startsWith(`(a) untagged route POST ${BODY_LOG_PROBE_PATH}`),
      ),
    ).toBe(true);
  });

  it('no file under apps/api/src mentions the probe routes or imports from test/', () => {
    const srcRoot = fileURLToPath(new URL('../../src', import.meta.url));
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)],
      );
    const sources = files(srcRoot).filter((file) => file.endsWith('.ts'));
    expect(sources.length, 'found no source file to scan').toBeGreaterThanOrEqual(10);
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      expect(text, file).not.toMatch(
        /probe-routes|probe-projects|PROBE_ROUTES|BODY_LOG_PROBE|mountBodyLoggingProbe|__probe/,
      );
      expect(text, file).not.toMatch(/from\s+['"][^'"]*\/test\//);
    }
  });
});

describe('N10: the auth mount chain is checked on a hand-built stack (the guard must come before Better Auth)', () => {
  function miniApp(chain: readonly ('authAllowlist' | 'csrfGuard' | 'authHandler')[]): Express {
    const app = express();
    app.use(
      infra('requestId', ((_q, _s, n) => {
        n();
      }) as RequestHandler),
    );
    app.use(
      infra('clientIp', ((_q, _s, n) => {
        n();
      }) as RequestHandler),
    );
    app.use(
      infra('requestLogger', ((_q, _s, n) => {
        n();
      }) as RequestHandler),
    );
    app.all(
      '/api/auth/*splat',
      ...chain.map((name) =>
        infra(name, ((_q, _s, n) => {
          n();
        }) as RequestHandler),
      ),
    );
    app.use(
      infra('jsonBody', ((_q, _s, n) => {
        n();
      }) as RequestHandler),
    );
    app.use(
      infra('csrfGuard', ((_q, _s, n) => {
        n();
      }) as RequestHandler),
    );
    registerRoutes(app, ROUTES, {
      auth: { resolvePrincipal: () => Promise.resolve(null) },
      db: {
        withMember: () => Promise.reject(new Error('unused')),
        createOrgWithOwner: () => Promise.reject(new Error('unused')),
      },
    });
    app.use(infra('notFound', passThrough()));
    const errorLayer: ErrorRequestHandler = (_err, _req, _res, n) => {
      n();
    };
    app.use(infra('errorHandler', errorLayer));
    return app;
  }

  it('control: the expected chain passes', () => {
    expect(problemsOf(miniApp(['authAllowlist', 'csrfGuard', 'authHandler']))).toEqual([]);
  });

  it('the mount without the CSRF guard is reported', () => {
    expect(
      problemsOf(miniApp(['authAllowlist', 'authHandler'])).some((p) =>
        p.startsWith("(c) the auth mount's handler chain"),
      ),
    ).toBe(true);
  });

  it('the guard AFTER Better Auth is reported', () => {
    expect(
      problemsOf(miniApp(['authAllowlist', 'authHandler', 'csrfGuard'])).some((p) =>
        p.startsWith("(c) the auth mount's handler chain"),
      ),
    ).toBe(true);
  });
});
