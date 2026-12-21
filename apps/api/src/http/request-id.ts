import { randomBytes } from 'node:crypto';

import type { RequestHandler, Response } from 'express';

/**
 * Always server-generated: an inbound `x-request-id` is ignored, so a client cannot forge or inject a
 * correlation id into logs. 12 random bytes in base64url (16 characters).
 */
export function requestId(): RequestHandler {
  return (_req, res, next) => {
    const id = randomBytes(12).toString('base64url');
    res.locals.requestId = id;
    res.setHeader('x-request-id', id);
    next();
  };
}

export function requestIdOf(res: Response): string {
  const value: unknown = res.locals.requestId;
  return typeof value === 'string' ? value : 'unknown';
}
