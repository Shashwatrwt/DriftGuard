import type { Principal } from '@driftguard/core';
import express from 'express';
import type { Express } from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineRoute, registerRoutes } from '../../src/http/define-route.js';
import { requestId } from '../../src/http/request-id.js';
import { ROUTES } from '../../src/routes/index.js';
import { freshId } from '../../../../packages/db/test/harness/owner-url.js';
import {
  CSRF_VARIANTS,
  REFUSED_VARIANTS,
  crossSiteViolations,
  csrfTargets,
  expectedRowCount,
} from '../support/csrf-cases.js';
import type { CsrfContext, CsrfRun, Send } from '../support/csrf-cases.js';
import { listen, parseJson } from '../support/http.js';
import type { TestServer } from '../support/http.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import { JSON_HEADERS, ORIGIN, openStubApp } from '../support/stub-app.js';

/**
 * The generated CSRF suite, Docker-free half (the real-stack half is test/integration/csrf-generated.test.ts): the
 * generator, its non-vacuity, a NEGATIVE CONTROL (the same function against an app with no guard must find
 * violations) and a TEST-ONLY method-coverage row. Bodies parse, so none of this depends on whether the JSON parser runs
 * before or after the guard (P-B4 records that order separately).
 */

const ctx: CsrfContext = {
  email: 'user@example.test',
  password: 'correct horse battery staple',
  unverifiedEmail: 'unverified@example.test',
  cookie: 'session=unused',
};
const run: CsrfRun = { nextAddress: () => '127.0.0.1', trustedOrigin: ORIGIN, ctx };

describe('the generator', () => {
  const targets = csrfTargets(ROUTES);
  const labels = targets.map((t) => t.label);

  it('is not vacuous: every non-GET route and every non-GET auth endpoint, and nothing else', () => {
    expect(targets.length).toBeGreaterThanOrEqual(5);
    expect(labels).toContain('POST /api/orgs');
    for (const auth of [
      'POST /api/auth/sign-up/email',
      'POST /api/auth/sign-in/email',
      'POST /api/auth/sign-out',
      'POST /api/auth/send-verification-email',
    ]) {
      expect(labels).toContain(auth);
    }
    expect(new Set(labels).size).toBe(labels.length);
    expect(targets.some((t) => t.method === 'GET')).toBe(false);
    const writes = ROUTES.filter((def) => def.method !== 'GET').map((d) => `${d.method} ${d.path}`);
    expect(labels.filter((l) => !l.includes('/api/auth/')).sort()).toEqual([...writes].sort());
  });

  it('covers org-scoped routes too: path parameters are filled, so the request is well formed', () => {
    const probe = csrfTargets(PROBE_ROUTES);
    const patch = probe.find((t) => t.label.startsWith('PATCH /api/orgs/:orgId/probe-projects'));
    expect(patch).toBeDefined();
    expect(patch?.path).not.toContain(':');
    expect(patch?.path).toMatch(/^\/api\/orgs\/[0-9a-f-]{36}\/probe-projects\/[0-9a-f-]{36}$/);
  });

  it('every body is JSON that parses, and a registry body satisfies its own schema (so the guard, not the parser, decides)', () => {
    for (const target of targets) {
      const parsed: unknown = JSON.parse(target.body(ctx));
      expect(typeof parsed, target.label).toBe('object');
    }
    for (const def of ROUTES.filter((d) => d.method !== 'GET')) {
      const target = targets.find((t) => t.label === `${def.method} ${def.path}`);
      expect(def.body?.safeParse(JSON.parse(target?.body(ctx) ?? 'null')).success, def.path).toBe(
        true,
      );
    }
  });

  it('names every variant the spec lists (N13, §5.2) and the near misses of the trusted origin', () => {
    const ids = CSRF_VARIANTS.map((v) => v.id);
    for (const named of [
      'cross-origin Origin',
      'no Origin, Sec-Fetch-Site cross-site',
      'trusted Origin, text/plain',
      'trusted Origin, application/x-www-form-urlencoded',
      'trusted Origin, multipart/form-data',
      'near miss: trusted origin as a prefix of another host',
      'near miss: same host, different port',
      'near miss: same host and port, different scheme',
      'near miss: userinfo form (trusted origin, then @evil)',
    ]) {
      expect(ids, named).toContain(named);
    }
    expect(CSRF_VARIANTS.filter((v) => v.kind === 'observe')).toHaveLength(1);
  });

  it('the near-miss origins really are different strings from the trusted one, built from it', () => {
    const near = REFUSED_VARIANTS.filter((v) => v.id.startsWith('near miss'));
    expect(near).toHaveLength(4);
    const origins = near.map((v) => v.headers(ORIGIN).origin);
    expect(origins).toEqual([
      'http://localhost:3000.evil.example',
      'http://localhost:3001',
      'https://localhost:3000',
      'http://localhost:3000@evil.example',
    ]);
    for (const origin of origins) expect(origin).not.toBe(ORIGIN);
  });

  it('row count: targets x refused variants x {session, no session}', () => {
    expect(expectedRowCount(targets)).toBe(targets.length * REFUSED_VARIANTS.length * 2);
  });
});

describe('the suite against the real createApp (stub Better Auth): no violation, and every row was sent', () => {
  it('every cross-site row is a 403 with the fixed envelope and no Set-Cookie', async () => {
    const stub = await openStubApp({ routes: ROUTES });
    try {
      const targets = csrfTargets(ROUTES);
      let sent = 0;
      const send: Send = (spec) => {
        sent += 1;
        return stub.server.request(spec);
      };
      expect(await crossSiteViolations(send, targets, run)).toEqual([]);
      expect(sent).toBe(expectedRowCount(targets));
      expect(stub.handled).toEqual([]); // the stub Better Auth handler was never reached
    } finally {
      await stub.close();
    }
  });
});

describe('NEGATIVE CONTROL: an app whose routes lack the guard', () => {
  let server: TestServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('the same function reports violations, naming the unguarded route', async () => {
    const app = express();
    app.use(requestId());
    app.use(express.json({ limit: '100kb' }));
    // the registry mounted WITHOUT a guard layer
    registerRoutes(app, ROUTES, {
      auth: { resolvePrincipal: () => Promise.resolve(null) },
      db: {
        withMember: () => Promise.reject(new Error('unused')),
        createOrgWithOwner: () => Promise.reject(new Error('unused')),
      },
    });
    const listening = await listen(app);
    server = listening;
    const violations = await crossSiteViolations(
      (spec) => listening.request(spec),
      csrfTargets(ROUTES),
      run,
    );
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.some((v) => v.includes('POST /api/orgs'))).toBe(true);
    expect(violations.some((v) => v.includes('expected 403'))).toBe(true);
  });
});

describe('TEST-ONLY method coverage: POST, PUT, PATCH, DELETE are all refused cross-site (fixtures, never in ROUTES)', () => {
  const body = z.strictObject({ name: z.string() });
  const run1 = () => Promise.resolve({ status: 200, body: {} });
  const fixtures = [
    defineRoute({
      method: 'POST',
      path: '/api/fixture-post',
      scope: 'self',
      action: 'org:create',
      audit: 'org.created',
      body,
      run: run1,
    }),
    defineRoute({
      method: 'PATCH',
      path: '/api/orgs/:orgId/fixture-patch',
      scope: 'org',
      action: 'project:update',
      audit: 'org.created',
      body,
      run: run1,
    }),
    defineRoute({
      method: 'DELETE',
      path: '/api/orgs/:orgId/fixture-delete',
      scope: 'org',
      action: 'project:update',
      audit: 'org.created',
      body,
      run: run1,
    }),
  ];

  it('PUT is not a registry method: defineRoute refuses it (HttpMethod has none), so PUT is covered by a raw route only', () => {
    expect(() =>
      defineRoute({
        method: 'PUT' as never,
        path: '/api/fixture-put',
        scope: 'self',
        action: 'org:create',
        audit: 'org.created',
        body,
        run: run1,
      }),
    ).toThrow(/unsupported method/);
  });

  it('cross-site: 403, nothing reaches authentication or the handler; same-origin: reaches it', async () => {
    let principalLookups = 0;
    let putHits = 0;
    const stub = await openStubApp({
      routes: fixtures,
      resolvePrincipal: (): Promise<Principal | null> => {
        principalLookups += 1;
        return Promise.resolve(null);
      },
      mountRoutes: (app: Express) => {
        app.put('/fixture-put', (_req, res) => {
          putHits += 1;
          res.json({ put: true });
        });
      },
    });
    try {
      const orgId = freshId();
      const paths: Record<string, string> = {
        POST: '/api/fixture-post',
        PUT: '/fixture-put',
        PATCH: `/api/orgs/${orgId}/fixture-patch`,
        DELETE: `/api/orgs/${orgId}/fixture-delete`,
      };
      const attack = { origin: 'https://evil.example', 'content-type': 'application/json' };
      for (const [method, path] of Object.entries(paths)) {
        const res = await stub.server.request({
          method,
          path,
          headers: attack,
          body: '{"name":"x"}',
        });
        expect(res.status, `${method} cross-site`).toBe(403);
        expect(parseJson(res), method).toMatchObject({ error: { code: 'csrf_rejected' } });
      }
      expect(principalLookups).toBe(0);
      expect(putHits).toBe(0);
      // control: the same four requests from the trusted origin DO reach the pipeline / the handler
      for (const [method, path] of Object.entries(paths)) {
        const res = await stub.server.request({
          method,
          path,
          headers: JSON_HEADERS,
          body: '{"name":"x"}',
        });
        expect(res.status, `${method} same-origin`).toBe(method === 'PUT' ? 200 : 401);
      }
      expect(principalLookups).toBe(3);
      expect(putHits).toBe(1);
    } finally {
      await stub.close();
    }
  });
});
