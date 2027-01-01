import { canonicalJson, sha256Hex } from '@driftguard/core';

import { parseProviderRequest } from './request.js';

/**
 * Version of the key scheme. It appears twice: as the `v` field INSIDE the hashed document and as the prefix of
 * the key. It changes only when the canonical form of an existing request would change. A new optional field does
 * not change existing keys (an absent field is omitted), so adding one needs no bump. After a bump, an old
 * recording is a loud miss, never a misread (docs/adr/0020).
 */
export const REQUEST_KEY_VERSION = 'v1';

const SCHEME = 'driftguard.provider-request';

/**
 * Rebuilds the value without keys whose value is `undefined`, so `{ system: undefined }` and `{}` are the same
 * request. `Object.fromEntries` defines own properties, so a key named `__proto__` inside free JSON is kept as
 * data and not turned into a prototype assignment (which would silently drop it from the hash).
 */
export function withoutUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, withoutUndefined(item)]),
    );
  }
  return value;
}

/**
 * The exact document that is hashed: canonical JSON of `{ request, scheme, v }`. The WHOLE parsed request is in
 * it, generically, so a field the schema accepts can never be forgotten by the key. Nothing else goes in: no
 * org, no recording id, no sample index, no credential, no header, no timeout, no id, no timestamp.
 *
 * Throws `RequestValidationError` for an invalid request; a request that cannot be sent has no key.
 */
export function canonicalRequestDocument(input: unknown): string {
  const request = withoutUndefined(parseProviderRequest(input));
  return canonicalJson({ request, scheme: SCHEME, v: 1 });
}

/** `v1-<64 hex>`: the versioned cache key of a request. One argument: nothing else can influence it. */
export function requestHash(input: unknown): string {
  return `${REQUEST_KEY_VERSION}-${sha256Hex(canonicalRequestDocument(input))}`;
}
