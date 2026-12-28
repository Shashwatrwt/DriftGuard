import { z } from 'zod';

import type { RouteDef } from '../../src/http/define-route.js';

/**
 * Strictness tripwire (ADR 0017, M2b-2b-3b). `defineRoute` proves only the TOP level of a body schema (by behaviour).
 * This walks the whole schema, through Zod's PUBLIC `z.toJSONSchema` in input mode (probe P-B7,
 * `docs/results/m2b2-b-3b-p-b7-zod-probe.txt`): a strict object is emitted with `additionalProperties: false`, a
 * stripping one without it, a loose one with `{}`. Fail closed: a node that is not provably strict is reported, and the
 * only way to admit one is a listed exception with a reason.
 */

export interface OpenNode {
  /** JSON pointer inside the emitted schema, e.g. `#/properties/inner`. The root is `#`. */
  readonly path: string;
  readonly reason: string;
}

/** An open-key node a route is allowed to have. Keyed by route and schema path; the reason is mandatory. */
export interface OpenKeyException {
  readonly key: string;
  readonly reason: string;
}

type Json = Record<string, unknown>;

const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** RFC 6901 escaping of one pointer segment. */
const seg = (name: string): string => name.replaceAll('~', '~0').replaceAll('/', '~1');

/** Keywords that say what a node accepts. A node with none of them accepts any value. */
const TYPED_KEYWORDS = ['type', 'enum', 'const'] as const;
const COMBINATORS = ['anyOf', 'oneOf', 'allOf'] as const;

/**
 * Every node of `schema` that is not provably strict. Empty = every object at every level rejects unknown keys.
 * What is reported (all fail closed):
 *  - an object that strips unknown keys (no `additionalProperties`) or accepts them (`{}`, or a value schema: z.record);
 *  - a node that accepts any value (`z.unknown()`, `z.any()`, an empty schema, `true`);
 *  - a node of a shape this walker does not know;
 *  - a schema that cannot be converted at all.
 * Walked: properties, array items, tuple items, every branch of a union, intersection or conditional, map values, and
 * `$ref` targets (once each, so a recursive schema terminates; a node behind a ref is reported where it is first reached).
 */
export function openNodes(schema: z.ZodType): OpenNode[] {
  let root: Json;
  try {
    const emitted: unknown = z.toJSONSchema(schema, {
      io: 'input',
      unrepresentable: 'any',
      cycles: 'ref',
      reused: 'inline',
    });
    if (!isJson(emitted))
      return [{ path: '#', reason: 'the schema did not convert to a JSON Schema object' }];
    root = emitted;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [{ path: '#', reason: `the schema could not be converted (${message}); fail closed` }];
  }
  const defs: Json = isJson(root.$defs) ? root.$defs : {};
  const out: OpenNode[] = [];
  const followed = new Set<string>();

  const open = (path: string, reason: string): void => {
    out.push({ path, reason });
  };

  const walk = (node: unknown, path: string): void => {
    if (node === false) return; // matches nothing (for example `items: false` of a tuple)
    if (node === true) {
      open(path, 'accepts any value (the schema is `true`)');
      return;
    }
    if (!isJson(node)) {
      open(path, 'a schema node of a shape this walker does not know');
      return;
    }

    if (typeof node.$ref === 'string') {
      const ref = node.$ref;
      if (ref === '#') return; // the root, already being walked
      const target = ref.startsWith('#/$defs/') ? defs[ref.slice('#/$defs/'.length)] : undefined;
      if (target === undefined) {
        open(path, `an unresolvable $ref (${ref})`);
        return;
      }
      if (followed.has(ref)) return;
      followed.add(ref);
      walk(target, path);
      return;
    }

    let recognised = TYPED_KEYWORDS.some((keyword) => keyword in node);
    for (const keyword of COMBINATORS) {
      const branches = node[keyword];
      if (!Array.isArray(branches)) continue;
      recognised = true;
      branches.forEach((branch: unknown, i) => {
        walk(branch, `${path}/${keyword}/${String(i)}`);
      });
    }
    for (const keyword of ['not', 'if', 'then', 'else'] as const) {
      if (keyword in node) {
        recognised = true;
        walk(node[keyword], `${path}/${keyword}`);
      }
    }

    const typeList = Array.isArray(node.type) ? node.type : [node.type];
    const isObject =
      typeList.includes('object') ||
      'properties' in node ||
      'additionalProperties' in node ||
      'patternProperties' in node ||
      'propertyNames' in node;
    if (isObject) {
      recognised = true;
      const extra = node.additionalProperties;
      if (extra === undefined) {
        open(path, 'an object that strips unknown keys (not a strict object)');
      } else if (extra !== false) {
        const loose = isJson(extra) && Object.keys(extra).length === 0;
        open(
          path,
          loose
            ? 'an object that keeps unknown keys of any value (z.looseObject)'
            : 'an open map: any key is accepted (z.record)',
        );
        if (!loose) walk(extra, `${path}/additionalProperties`);
      }
      if (isJson(node.properties)) {
        for (const [key, child] of Object.entries(node.properties)) {
          walk(child, `${path}/properties/${seg(key)}`);
        }
      }
      if (isJson(node.patternProperties)) {
        for (const [key, child] of Object.entries(node.patternProperties)) {
          walk(child, `${path}/patternProperties/${seg(key)}`);
        }
      }
    }

    if ('items' in node) {
      recognised = true;
      walk(node.items, `${path}/items`);
    }
    if (Array.isArray(node.prefixItems)) {
      recognised = true;
      node.prefixItems.forEach((item: unknown, i) => {
        walk(item, `${path}/prefixItems/${String(i)}`);
      });
    }

    if (!recognised) open(path, 'accepts any value (z.unknown, z.any or an empty schema)');
  };

  walk(root, '#');
  return out;
}

/**
 * Admitted open-key nodes. Empty today: every body schema of the registry is fully strict. M3 case schemas carry
 * `params: z.record(...)`; the slice that adds such a route lists it here, with a reason, or it fails.
 */
export const OPEN_KEY_EXCEPTIONS: readonly OpenKeyException[] = [];

export const keyOf = (def: Pick<RouteDef, 'method' | 'path'>, path: string): string =>
  `${def.method} ${def.path}${path}`;

export interface BodyCheck {
  /** `METHOD path` of every non-GET route whose body was walked. */
  readonly checked: readonly string[];
  /** One message per open node that no exception admits. */
  readonly violations: readonly string[];
  /** Problems with the exception list itself: empty reason, no such route, no such node. */
  readonly exceptionProblems: readonly string[];
}

export function checkBodies(
  routes: readonly RouteDef[],
  exceptions: readonly OpenKeyException[],
): BodyCheck {
  const checked: string[] = [];
  const violations: string[] = [];
  const seenKeys = new Set<string>();
  for (const def of routes) {
    if (def.method === 'GET' || def.body === undefined) continue;
    checked.push(`${def.method} ${def.path}`);
    for (const node of openNodes(def.body)) {
      const key = keyOf(def, node.path);
      seenKeys.add(key);
      if (!exceptions.some((entry) => entry.key === key)) {
        violations.push(`${def.method} ${def.path} ${node.path}: ${node.reason}`);
      }
    }
  }
  const exceptionProblems: string[] = [];
  for (const entry of exceptions) {
    if (entry.reason.trim() === '') exceptionProblems.push(`${entry.key}: empty reason`);
    if (!seenKeys.has(entry.key)) {
      exceptionProblems.push(`${entry.key}: stale (no open node with this key exists)`);
    }
  }
  return { checked, violations, exceptionProblems };
}
