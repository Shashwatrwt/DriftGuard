import type { RequestHandler } from 'express';

import type { Logger } from '../logging/logger.js';
import { requestIdOf } from './request-id.js';

/** Login events for the six exposed endpoints, derived from (method, path) and the status code. No hook needed. */
const AUTH_EVENTS = new Map<string, string>([
  ['POST /api/auth/sign-up/email', 'auth.sign_up'],
  ['POST /api/auth/sign-in/email', 'auth.sign_in'],
  ['POST /api/auth/sign-out', 'auth.sign_out'],
  ['GET /api/auth/get-session', 'auth.get_session'],
  ['GET /api/auth/verify-email', 'auth.verify_email'],
  ['POST /api/auth/send-verification-email', 'auth.send_verification_email'],
]);

const MAX_PATH = 200;

/**
 * One line per request. It logs the path without its query string (the verification token travels in the query),
 * never a header and never a body: the logger is handed only the fields named here.
 */
export function requestLogger(logger: Logger): RequestHandler {
  return (req, res, next) => {
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const raw = req.originalUrl;
      const query = raw.indexOf('?');
      const path = (query === -1 ? raw : raw.slice(0, query)).slice(0, MAX_PATH);
      const event = AUTH_EVENTS.get(`${req.method} ${path}`);
      const line = {
        reqId: requestIdOf(res),
        ...(event === undefined ? {} : { event }),
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Number((process.hrtime.bigint() - started) / 1_000n) / 1000,
        ip: req.ip,
      };
      if (res.statusCode >= 500) logger.error(line, 'request');
      else logger.info(line, 'request');
    });
    next();
  };
}
