import { canonicalJson } from '@driftguard/core';

import type { ProviderRequest } from '../src/request.js';

type Path = readonly (string | number)[];

/** Drops keys whose value is `undefined` (deep). The test's OWN copy: it must not share code with the hash. */
export function stripUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripUndefined);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, stripUndefined(item)]),
    );
  }
  return value;
}

/** The canonical form of a request as the TEST sees it (core's canonicalJson on the test's own object). */
export function canonicalOf(request: unknown): string {
  return canonicalJson(stripUndefined(request));
}

/** `messages.3.content.0.text` with indices replaced by `*`, so paths can be grouped and listed. */
export function shape(path: Path): string {
  return path.map((part) => (typeof part === 'number' ? '*' : part)).join('.');
}

function isLeaf(value: unknown): boolean {
  return typeof value !== 'object' || value === null;
}

export function leafPaths(value: unknown, prefix: Path = []): Path[] {
  if (isLeaf(value)) return [prefix];
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => leafPaths(item, [...prefix, i]));
  }
  return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
    leafPaths(item, [...prefix, key]),
  );
}

function containerPaths(value: unknown, prefix: Path = []): { path: Path; value: unknown }[] {
  if (isLeaf(value)) return [];
  const own = [{ path: prefix, value }];
  const children = Array.isArray(value)
    ? value.flatMap((item, i) => containerPaths(item, [...prefix, i]))
    : Object.entries(value as Record<string, unknown>).flatMap(([key, item]) =>
        containerPaths(item, [...prefix, key]),
      );
  return [...own, ...children];
}

function at(root: unknown, path: Path): unknown {
  let current = root;
  for (const part of path) current = (current as Record<string, unknown>)[String(part)];
  return current;
}

function setAt(root: unknown, path: Path, value: unknown): void {
  const parent = at(root, path.slice(0, -1)) as Record<string, unknown>;
  const last = path[path.length - 1];
  if (last === undefined) throw new Error('setAt: empty path');
  parent[String(last)] = value;
}

function removeKey(root: unknown, path: Path): void {
  const parent = at(root, path.slice(0, -1)) as Record<string, unknown>;
  const last = path[path.length - 1];
  if (last === undefined) throw new Error('removeKey: empty path');
  Reflect.deleteProperty(parent, String(last));
}

/** Free JSON (tool schemas, tool-call arguments, tool-result content, a json_schema): any JSON is valid there. */
function isJsonPath(path: Path): boolean {
  const p = path.join('.');
  return (
    /^tools\.\d+\.inputSchema(\.|$)/.test(p) ||
    /^messages\.\d+\.content\.\d+\.(arguments|content)(\.|$)/.test(p) ||
    /^responseFormat\.schema(\.|$)/.test(p)
  );
}

/** Shortest legal length of an array, so a removal never produces a schema-invalid request by construction. */
function minLength(path: Path): number {
  const p = path.join('.');
  return p === 'messages' || /^messages\.\d+\.content$/.test(p) ? 1 : 0;
}

export interface Mutation {
  /** `<kind>:<path>`, used in assertion messages. */
  label: string;
  /** Shape of the path (indices as `*`), for the coverage guard. */
  shape: string;
  apply: (clone: ProviderRequest) => void;
}

export interface MutationSet {
  mutations: Mutation[];
  /** Leaves that are not mutated in place (discriminators: changing them makes the request invalid). */
  excludedShapes: string[];
}

const DISCRIMINATORS = [/^messages\.\d+\.role$/, /^messages\.\d+\.content\.\d+\.type$/];

function changedLeaf(path: Path, value: unknown): unknown {
  const p = path.join('.');
  if (p === 'provider') return value === 'other-vendor' ? 'fake' : 'other-vendor';
  if (p === 'toolChoice') return value === 'auto' ? 'none' : 'auto';
  if (p === 'responseFormat.type') return value === 'text' ? 'json' : 'text';
  if (p === 'params.temperature') return value === 2 ? 1.9 : (value as number) + 0.1;
  if (p === 'params.topP') return value === 0 ? 0.25 : (value as number) / 2;
  if (typeof value === 'string') return `${value}x`;
  if (typeof value === 'number') return value + 1;
  if (typeof value === 'boolean') return !value;
  return false; // null
}

const ABSENT_TOP_LEVEL: [string, unknown][] = [
  ['system', 'sys'],
  ['tools', [{ name: 't', inputSchema: {} }]],
  ['toolChoice', 'auto'],
  ['params', { seed: 7 }],
  ['responseFormat', { type: 'json' }],
];
const ABSENT_PARAMS: [string, unknown][] = [
  ['temperature', 0.5],
  ['topP', 0.5],
  ['maxOutputTokens', 10],
  ['seed', 7],
  ['stop', ['zz']],
];

/**
 * Every single-step change of a request that should alter its meaning: each leaf changed, each optional field
 * added and removed, each array element removed, swapped and duplicated, each free-JSON object given a new key
 * and each key removed. Each is a separate mutation of a fresh deep clone.
 */
export function mutationsFor(request: ProviderRequest): MutationSet {
  const mutations: Mutation[] = [];
  const excluded = new Set<string>();

  for (const path of leafPaths(request)) {
    const value = at(request, path);
    const isDiscriminator =
      DISCRIMINATORS.some((re) => re.test(path.join('.'))) ||
      (path.join('.') === 'responseFormat.type' && value === 'json_schema');
    if (isDiscriminator) {
      excluded.add(shape(path));
      continue;
    }
    const next = changedLeaf(path, value);
    mutations.push({
      label: `leaf:${path.join('.')}`,
      shape: shape(path),
      apply: (clone) => {
        setAt(clone, path, next);
      },
    });
  }

  const top = request as unknown as Record<string, unknown>;
  for (const [key, addition] of ABSENT_TOP_LEVEL) {
    mutations.push(
      key in top
        ? {
            label: `remove:${key}`,
            shape: key,
            apply: (clone) => {
              removeKey(clone, [key]);
            },
          }
        : {
            label: `add:${key}`,
            shape: key,
            apply: (clone) => {
              setAt(clone, [key], structuredClone(addition));
            },
          },
    );
  }
  if (request.params !== undefined) {
    const params = request.params as Record<string, unknown>;
    for (const [key, addition] of ABSENT_PARAMS) {
      const path: Path = ['params', key];
      mutations.push(
        key in params
          ? {
              label: `remove:params.${key}`,
              shape: shape(path),
              apply: (clone) => {
                removeKey(clone, path);
              },
            }
          : {
              label: `add:params.${key}`,
              shape: shape(path),
              apply: (clone) => {
                setAt(clone, path, structuredClone(addition));
              },
            },
      );
    }
  }
  (request.tools ?? []).forEach((tool, i) => {
    const path: Path = ['tools', i, 'description'];
    mutations.push(
      tool.description === undefined
        ? {
            label: `add:tools.${String(i)}.description`,
            shape: shape(path),
            apply: (clone) => {
              setAt(clone, path, 'd');
            },
          }
        : {
            label: `remove:tools.${String(i)}.description`,
            shape: shape(path),
            apply: (clone) => {
              removeKey(clone, path);
            },
          },
    );
  });
  for (const { path, value } of containerPaths(request)) {
    const p = path.join('.');
    if (
      /^messages\.\d+\.content\.\d+$/.test(p) &&
      (value as { type?: string }).type === 'tool_result'
    ) {
      const isErrorPath: Path = [...path, 'isError'];
      const has = 'isError' in (value as Record<string, unknown>);
      mutations.push(
        has
          ? {
              label: `remove:${p}.isError`,
              shape: shape(isErrorPath),
              apply: (clone) => {
                removeKey(clone, isErrorPath);
              },
            }
          : {
              label: `add:${p}.isError`,
              shape: shape(isErrorPath),
              apply: (clone) => {
                setAt(clone, isErrorPath, true);
              },
            },
      );
    }
    if (Array.isArray(value)) {
      const items = value as unknown[];
      const min = minLength(path);
      for (let i = 0; i < items.length; i++) {
        if (items.length > min) {
          mutations.push({
            label: `remove-element:${p}.${String(i)}`,
            shape: `${shape(path)}.-`,
            apply: (clone) => {
              (at(clone, path) as unknown[]).splice(i, 1);
            },
          });
        }
        if (i + 1 < items.length) {
          mutations.push({
            label: `swap:${p}.${String(i)}`,
            shape: `${shape(path)}.swap`,
            apply: (clone) => {
              const array = at(clone, path) as unknown[];
              const a = array[i];
              array[i] = array[i + 1];
              array[i + 1] = a;
            },
          });
        }
      }
      if (items.length > 0) {
        mutations.push({
          label: `duplicate-last:${p}`,
          shape: `${shape(path)}.+`,
          apply: (clone) => {
            const array = at(clone, path) as unknown[];
            array.push(structuredClone(array[array.length - 1]));
          },
        });
      } else if (isJsonPath(path)) {
        mutations.push({
          label: `append:${p}`,
          shape: `${shape(path)}.+`,
          apply: (clone) => {
            (at(clone, path) as unknown[]).push(1);
          },
        });
      }
    } else if (isJsonPath(path) && typeof value === 'object' && value !== null) {
      mutations.push({
        label: `add-key:${p}`,
        shape: `${shape(path)}.+key`,
        apply: (clone) => {
          setAt(clone, [...path, 'zz_added'], 1);
        },
      });
      for (const key of Object.keys(value)) {
        mutations.push({
          label: `remove-key:${p}.${key}`,
          shape: `${shape(path)}.-key`,
          apply: (clone) => {
            removeKey(clone, [...path, key]);
          },
        });
      }
    }
  }

  return { mutations, excludedShapes: [...excluded].sort() };
}
