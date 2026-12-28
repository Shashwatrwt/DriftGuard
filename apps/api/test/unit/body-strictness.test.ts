import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineRoute } from '../../src/http/define-route.js';
import { ROUTES } from '../../src/routes/index.js';
import { PROBE_ROUTES } from '../support/probe-routes.js';
import { OPEN_KEY_EXCEPTIONS, checkBodies, openNodes } from '../support/schema-walk.js';
import type { OpenKeyException } from '../support/schema-walk.js';

/**
 * Strictness tripwire (ADR 0017, M2b-2b-3b; owner amendment of 2026-12-22: "request body schemas use .strict(), nested
 * keys included"). `defineRoute` checks the top level by behaviour; this walks every level of every declared body schema
 * of every non-GET route and fails closed. The only way to admit an open node is a listed exception with a reason.
 */

const paths = (schema: z.ZodType): string[] => openNodes(schema).map((node) => node.path);

describe('the walker: which nodes are not provably strict (probe P-B7 fixed the emitted shape)', () => {
  const lazyStrict: z.ZodType = (() => {
    interface Node {
      next?: Node | undefined;
    }
    const node: z.ZodType<Node> = z.lazy(() => z.strictObject({ next: node.optional() }));
    return z.strictObject({ tree: node });
  })();
  const lazyStrip: z.ZodType = z.strictObject({
    l: z.lazy(() => z.object({ x: z.string() })),
  });

  const cases: [string, z.ZodType, string[]][] = [
    ['strict flat', z.strictObject({ a: z.string(), b: z.number() }), []],
    ['strict nested', z.strictObject({ inner: z.strictObject({ x: z.string() }) }), []],
    [
      'strict, only primitives and refinements',
      z.strictObject({ s: z.string().min(1).max(5) }),
      [],
    ],
    ['top level strips', z.object({ a: z.string() }), ['#']],
    ['top level loose', z.looseObject({ a: z.string() }), ['#']],
    [
      'nested strip',
      z.strictObject({ inner: z.object({ x: z.string() }) }),
      ['#/properties/inner'],
    ],
    [
      'nested loose',
      z.strictObject({ inner: z.looseObject({ x: z.string() }) }),
      ['#/properties/inner'],
    ],
    [
      'strip inside optional',
      z.strictObject({ inner: z.object({ x: z.string() }).optional() }),
      ['#/properties/inner'],
    ],
    [
      'strip inside nullable',
      z.strictObject({ inner: z.object({ x: z.string() }).nullable() }),
      ['#/properties/inner/anyOf/0'],
    ],
    [
      'array of stripping objects',
      z.strictObject({ list: z.array(z.object({ x: z.string() })) }),
      ['#/properties/list/items'],
    ],
    [
      'one union member strips',
      z.strictObject({
        u: z.union([z.strictObject({ k: z.literal('a') }), z.object({ k: z.literal('b') })]),
      }),
      ['#/properties/u/anyOf/1'],
    ],
    [
      'one discriminated-union member strips',
      z.strictObject({
        d: z.discriminatedUnion('k', [
          z.strictObject({ k: z.literal('a') }),
          z.object({ k: z.literal('b') }),
        ]),
      }),
      ['#/properties/d/oneOf/1'],
    ],
    [
      'intersection with a stripping side (emitted merged: fail closed)',
      z.strictObject({
        i: z.intersection(z.strictObject({ a: z.string() }), z.object({ b: z.string() })),
      }),
      ['#/properties/i'],
    ],
    [
      'stripping object inside a tuple',
      z.strictObject({ t: z.tuple([z.object({ x: z.string() })]) }),
      ['#/properties/t/prefixItems/0'],
    ],
    [
      'stripping object behind a transform',
      z.strictObject({ p: z.object({ x: z.string() }).transform((value) => value.x) }),
      ['#/properties/p'],
    ],
    ['stripping object behind z.lazy', lazyStrip, ['#/properties/l']],
    ['a recursive strict schema terminates and is strict', lazyStrict, []],
    [
      'a record is an open map',
      z.strictObject({ r: z.record(z.string(), z.string()) }),
      ['#/properties/r'],
    ],
    [
      'a record of stripping objects reports the map and its value',
      z.strictObject({ r: z.record(z.string(), z.object({ x: z.string() })) }),
      ['#/properties/r', '#/properties/r/additionalProperties'],
    ],
    ['z.unknown() accepts anything', z.strictObject({ u: z.unknown() }), ['#/properties/u']],
    ['z.any() accepts anything', z.strictObject({ u: z.any() }), ['#/properties/u']],
  ];

  it.each(cases)('%s', (_label, schema, expected) => {
    expect(paths(schema)).toEqual(expected);
  });

  it('every open node carries a reason that names what is open', () => {
    const nodes = openNodes(
      z.strictObject({
        a: z.object({ x: z.string() }),
        r: z.record(z.string(), z.string()),
        u: z.unknown(),
      }),
    );
    expect(nodes).toHaveLength(3);
    for (const node of nodes) expect(node.reason.length).toBeGreaterThan(10);
  });
});

describe('the generated tripwire over every non-GET route', () => {
  const routes = [...ROUTES, ...PROBE_ROUTES];

  it('is not vacuous: it walks POST /api/orgs and a PATCH probe route', () => {
    const { checked } = checkBodies(routes, OPEN_KEY_EXCEPTIONS);
    expect(checked.length).toBeGreaterThanOrEqual(2);
    expect(checked).toContain('POST /api/orgs');
    expect(checked).toContain('PATCH /api/orgs/:orgId/probe-projects/:projectId');
    // every non-GET route of the table was walked, none skipped
    const writes = routes.filter((def) => def.method !== 'GET').map((d) => `${d.method} ${d.path}`);
    expect([...checked].sort()).toEqual([...writes].sort());
  });

  it('every body schema of the registry and of the probe routes is strict at every level', () => {
    const result = checkBodies(routes, OPEN_KEY_EXCEPTIONS);
    expect(result.violations).toEqual([]);
    expect(result.exceptionProblems).toEqual([]);
  });

  it('the exception list is empty today (nothing in the registry needs an open node)', () => {
    expect(OPEN_KEY_EXCEPTIONS).toEqual([]);
  });

  it('M2c-3: the three member write routes are walked (flat strict bodies: { role }, {} and {})', () => {
    const { checked } = checkBodies(routes, OPEN_KEY_EXCEPTIONS);
    for (const key of [
      'PATCH /api/orgs/:orgId/members/:userId',
      'DELETE /api/orgs/:orgId/members/:userId',
      'POST /api/orgs/:orgId/leave',
    ]) {
      expect(checked, key).toContain(key);
    }
  });

  it('M2c-1: the three org/project write routes are walked, and the nested gatePolicy is a node the walker visits', () => {
    const { checked } = checkBodies(routes, OPEN_KEY_EXCEPTIONS);
    for (const key of [
      'PATCH /api/orgs/:orgId',
      'POST /api/orgs/:orgId/projects',
      'PATCH /api/orgs/:orgId/projects/:projectId',
    ]) {
      expect(checked, key).toContain(key);
    }
    // gatePolicy is the only nested object in the project bodies: a walker that did not descend would pass anything.
    const create = ROUTES.find(
      (d) => d.method === 'POST' && d.path === '/api/orgs/:orgId/projects',
    );
    expect(create?.body).toBeDefined();
    if (create?.body === undefined) return;
    const asLoose = z.strictObject({
      slug: z.string(),
      gatePolicy: z.object({ on_inconclusive: z.string() }).optional(),
    });
    expect(paths(asLoose)).toEqual(['#/properties/gatePolicy']);
    expect(paths(create.body)).toEqual([]);
  });

  it('M2c-1: a .refine() on a strict object (the project PATCH rule "at least one field") still walks and reports no open node', () => {
    const refined = z
      .strictObject({ name: z.string().optional(), archived: z.boolean().optional() })
      .refine((p) => Object.values(p).some((v) => v !== undefined));
    expect(paths(refined)).toEqual([]);
    const refinedLoose = z
      .strictObject({ gatePolicy: z.object({ x: z.string() }).optional() })
      .refine(() => true);
    expect(paths(refinedLoose)).toEqual(['#/properties/gatePolicy']);
  });
});

describe('negative controls: the tripwire can fail', () => {
  /** A route that `defineRoute` ACCEPTS (strict top level) but whose body has an open node below it. */
  const fixture = (body: z.ZodType) =>
    defineRoute({
      method: 'PATCH',
      path: '/api/orgs/:orgId/fixture-things',
      scope: 'org',
      action: 'project:update',
      audit: 'org.created',
      body,
      run: () => Promise.resolve({ status: 200, body: {} }),
    });
  const nestedNonStrict = z.strictObject({ name: z.string(), inner: z.object({ x: z.string() }) });
  const withRecord = z.strictObject({ name: z.string(), params: z.record(z.string(), z.string()) });

  it('a strict top level with a non-strict nested object is accepted by defineRoute and reported by the tripwire', () => {
    const def = fixture(nestedNonStrict); // does not throw: the definition-time check sees the top level only
    const result = checkBodies([def], []);
    expect(result.checked).toEqual(['PATCH /api/orgs/:orgId/fixture-things']);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toContain(
      'PATCH /api/orgs/:orgId/fixture-things #/properties/inner',
    );
  });

  it('an unlisted z.record fails', () => {
    const result = checkBodies([fixture(withRecord)], []);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toContain('#/properties/params');
  });

  it('a listed z.record passes, and only the listed one', () => {
    const exceptions: OpenKeyException[] = [
      {
        key: 'PATCH /api/orgs/:orgId/fixture-things#/properties/params',
        reason: 'free-form string map by design (fixture)',
      },
    ];
    expect(checkBodies([fixture(withRecord)], exceptions).violations).toEqual([]);
    expect(checkBodies([fixture(withRecord)], exceptions).exceptionProblems).toEqual([]);
    // the same exception does not admit a different open node on the same route
    const both = z.strictObject({
      params: z.record(z.string(), z.string()),
      inner: z.object({ x: z.string() }),
    });
    const result = checkBodies([fixture(both)], exceptions);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toContain('#/properties/inner');
  });

  it('a stale exception fails: the route does not exist, or the node is no longer open', () => {
    const wrongRoute: OpenKeyException[] = [
      { key: 'POST /api/nowhere#/properties/params', reason: 'gone' },
    ];
    expect(checkBodies([fixture(withRecord)], wrongRoute).exceptionProblems).toEqual([
      'POST /api/nowhere#/properties/params: stale (no open node with this key exists)',
    ]);
    const fixed = z.strictObject({ name: z.string(), params: z.strictObject({ a: z.string() }) });
    const nowStrict: OpenKeyException[] = [
      { key: 'PATCH /api/orgs/:orgId/fixture-things#/properties/params', reason: 'was a record' },
    ];
    const result = checkBodies([fixture(fixed)], nowStrict);
    expect(result.violations).toEqual([]);
    expect(result.exceptionProblems).toHaveLength(1);
    expect(result.exceptionProblems[0]).toContain('stale');
  });

  it('an exception with an empty reason fails', () => {
    const exceptions: OpenKeyException[] = [
      { key: 'PATCH /api/orgs/:orgId/fixture-things#/properties/params', reason: '  ' },
    ];
    const result = checkBodies([fixture(withRecord)], exceptions);
    expect(result.exceptionProblems).toEqual([
      'PATCH /api/orgs/:orgId/fixture-things#/properties/params: empty reason',
    ]);
  });

  it('GET routes are skipped (they have no body)', () => {
    const get = ROUTES.filter((def) => def.method === 'GET');
    expect(get.length).toBeGreaterThanOrEqual(1);
    expect(checkBodies(get, []).checked).toEqual([]);
  });
});
