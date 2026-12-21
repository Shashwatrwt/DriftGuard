import type { IncomingHttpHeaders } from 'node:http';

import type { RequestHandler } from 'express';

import { sendError } from './errors.js';

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);
const JSON_CONTENT_TYPE = /^application\/json\s*(?:;|$)/i;

export type CsrfVerdict = 'ok' | 'origin' | 'content-type';

/**
 * Layer 2 of spec §5.2. `Origin` must be exactly one of the trusted origins; with no `Origin` the browser must
 * say `Sec-Fetch-Site: same-origin`; a request with neither is refused (that includes curl-style clients until
 * M7 bearer tokens exist). `Content-Type: application/json` is required whether or not there is a body: a
 * cross-site HTML form cannot send it without a preflight, which we never grant.
 */
export function checkCsrf(headers: IncomingHttpHeaders, trusted: ReadonlySet<string>): CsrfVerdict {
  const origin = headers.origin;
  if (origin !== undefined) {
    if (!trusted.has(origin)) return 'origin';
  } else if (headers['sec-fetch-site'] !== 'same-origin') {
    return 'origin';
  }
  const contentType = headers['content-type'];
  if (contentType === undefined || !JSON_CONTENT_TYPE.test(contentType)) return 'content-type';
  return 'ok';
}

/** Every refusal is a 403 with the same body, whatever the reason: a probing client learns nothing extra. */
export function csrfGuard(trustedOrigins: readonly string[]): RequestHandler {
  const trusted = new Set(trustedOrigins);
  return (req, res, next) => {
    if (SAFE_METHODS.has(req.method) || checkCsrf(req.headers, trusted) === 'ok') {
      next();
      return;
    }
    sendError(res, 403, 'csrf_rejected');
  };
}
