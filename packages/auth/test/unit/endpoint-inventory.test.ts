import { createAuth } from '../../src/index.js';
import type { AuthInstance } from '../../src/index.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { recordProbe } from '../support/probe-log.js';

/**
 * Probe U4 (M2 spec §0): Better Auth's endpoint inventory, taken from the configured instance (paths and
 * methods), so M2a-3's allowlist test (N18) iterates the real list instead of one written by hand. No database
 * connection is opened (the pool is lazy).
 *
 * Requirement asserted (spec §5.1, T14): the six endpoints we expose exist on the instance with the methods the
 * allowlist will name. The rest of the inventory is recorded, not asserted: that is the data N18 needs.
 */
const SIX = [
  ['POST', '/sign-up/email'],
  ['POST', '/sign-in/email'],
  ['POST', '/sign-out'],
  ['GET', '/get-session'],
  ['GET', '/verify-email'],
  ['POST', '/send-verification-email'],
] as const;

interface EndpointLike {
  path?: string;
  options?: { method?: string | string[] };
}

let instance: AuthInstance;
beforeAll(() => {
  instance = createAuth({
    databaseUrl: 'postgres://placeholder:placeholder@127.0.0.1:1/placeholder',
    secret: 'placeholder-secret-for-endpoint-inventory-0000000',
    baseURL: 'http://localhost:3000',
    trustedOrigins: ['http://localhost:3000'],
    production: false,
    sendVerificationEmail: () => undefined,
  });
});
afterAll(async () => {
  await instance.close();
});

function inventory(): { method: string; path: string; name: string }[] {
  const rows: { method: string; path: string; name: string }[] = [];
  for (const [name, endpoint] of Object.entries(
    instance.auth.api as Record<string, EndpointLike>,
  )) {
    const path = endpoint.path;
    const methods = endpoint.options?.method;
    if (path === undefined) continue;
    for (const method of Array.isArray(methods) ? methods : [methods ?? 'GET']) {
      rows.push({ method, path, name });
    }
  }
  return rows.sort((a, b) => (a.path + a.method).localeCompare(b.path + b.method));
}

describe('U4: endpoint inventory of the configured instance', () => {
  it('lists endpoints at all (not vacuous)', () => {
    expect(inventory().length).toBeGreaterThan(6);
  });

  it('contains the six endpoints we expose, with the methods the allowlist will name', () => {
    const have = new Set(inventory().map((e) => `${e.method} ${e.path}`));
    for (const [method, path] of SIX)
      expect(have.has(`${method} ${path}`), `${method} ${path}`).toBe(true);
  });

  it('records the full inventory and the part outside the allowlist', () => {
    const all = inventory();
    const allowed = new Set<string>(SIX.map(([m, p]) => `${m} ${p}`));
    const outside = all.filter((e) => !allowed.has(`${e.method} ${e.path}`));
    recordProbe('U4', {
      total: all.length,
      allowlisted: all
        .filter((e) => allowed.has(`${e.method} ${e.path}`))
        .map((e) => `${e.method} ${e.path}`),
      outsideAllowlist: outside.map((e) => `${e.method} ${e.path}`),
    });
    expect(outside.length).toBeGreaterThan(0); // the spec's premise: Better Auth ships many more than six
  });
});
