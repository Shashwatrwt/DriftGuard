/**
 * Canonical JSON (spec §2.8): object keys sorted by UTF-16 code unit (the order RFC 8785 uses), no
 * insignificant whitespace, array order preserved, numbers and strings as `JSON.stringify` writes them.
 * It is the single input to every content hash, so it is strict: a value with no JSON form (undefined, NaN,
 * Infinity, bigint, function, symbol, Date, Map, class instance, cycle) throws a TypeError rather than being
 * silently dropped, because a dropped key would make two different documents hash equal.
 */
export function canonicalJson(value: unknown): string {
  return write(value, new Set<object>(), '$');
}

function write(value: unknown, ancestors: Set<object>, path: string): string {
  switch (typeof value) {
    case 'string':
    case 'boolean':
      return JSON.stringify(value);
    case 'number':
      if (!Number.isFinite(value))
        throw new TypeError(`canonicalJson: non-finite number at ${path}`);
      return JSON.stringify(value);
    case 'object':
      return value === null ? 'null' : writeObject(value, ancestors, path);
    case 'undefined':
    case 'bigint':
    case 'function':
    case 'symbol':
      throw new TypeError(`canonicalJson: ${typeof value} is not JSON at ${path}`);
  }
}

function writeObject(value: object, ancestors: Set<object>, path: string): string {
  if (ancestors.has(value)) throw new TypeError(`canonicalJson: cycle at ${path}`);
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const items: string[] = [];
      for (let i = 0; i < value.length; i++) {
        items.push(write(value[i] as unknown, ancestors, `${path}[${String(i)}]`));
      }
      return `[${items.join(',')}]`;
    }
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError(`canonicalJson: non-plain object at ${path}`);
    }
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${write(record[key], ancestors, `${path}.${key}`)}`);
    return `{${members.join(',')}}`;
  } finally {
    ancestors.delete(value);
  }
}
