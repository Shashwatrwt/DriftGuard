import type { RequestHandler } from 'express';

import { sendNotFound } from './errors.js';

/**
 * The six Better Auth endpoints we expose (spec §5.1), matched by (method, path). Better Auth itself serves 32
 * (probe U4), including `POST /get-session` next to `GET /get-session`.
 */
export const AUTH_ALLOWLIST: ReadonlySet<string> = new Set([
  'POST /api/auth/sign-up/email',
  'POST /api/auth/sign-in/email',
  'POST /api/auth/sign-out',
  'GET /api/auth/get-session',
  'GET /api/auth/verify-email',
  'POST /api/auth/send-verification-email',
]);

/**
 * `url` is `req.url`: the string `toNodeHandler` hands to Better Auth (with `req.baseUrl === ''`, which is what
 * `app.all` gives). It is compared raw: no decoding, no case folding, no slash collapsing. Better Auth later
 * parses it with `new URL()`, which resolves dot segments and percent-encoded dots, so only a path that is
 * byte-identical to a literal here can reach a literal there. Everything else fails closed.
 */
export function isAllowedAuthRequest(method: string, url: string): boolean {
  const query = url.indexOf('?');
  const path = query === -1 ? url : url.slice(0, query);
  return AUTH_ALLOWLIST.has(`${method} ${path}`);
}

export function authAllowlist(): RequestHandler {
  return (req, res, next) => {
    if (req.baseUrl !== '' || !isAllowedAuthRequest(req.method, req.url)) {
      sendNotFound(res);
      return;
    }
    next();
  };
}
