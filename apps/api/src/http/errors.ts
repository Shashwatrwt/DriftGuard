import { ConflictError, RepoError } from '@driftguard/db';
import type { ErrorRequestHandler, RequestHandler, Response } from 'express';

import type { Logger } from '../logging/logger.js';
import { requestIdOf } from './request-id.js';

export function sendError(res: Response, status: number, code: string): void {
  res.status(status).json({ error: { code, requestId: requestIdOf(res) } });
}

export function sendNotFound(res: Response): void {
  sendError(res, 404, 'not_found');
}

export const notFound: RequestHandler = (_req, res) => {
  sendNotFound(res);
};

/**
 * A unique-constraint conflict that the API names. The org slug is the one accepted existence oracle (spec T10,
 * ADR 0007), so `orgs_slug_unique` answers `slug_taken`. Any other constraint (or none) stays the generic `conflict`.
 * Looked up with `Object.hasOwn`, so a prototype key (`constructor`) can never select a code.
 */
const CONFLICT_CODES: Readonly<Record<string, string>> = Object.freeze({
  orgs_slug_unique: 'slug_taken',
  // M2c-1: the caller is an active member and can already list the org's projects, so this reveals nothing new.
  projects_org_slug_unique: 'project_slug_taken',
});

/**
 * Domain errors to a status and a FIXED code (M2 spec §4.1). `NotFoundError` is the same 404 body as an unknown path,
 * so a stranger's org, an unknown org and a removed member cannot be told apart (T10). Nothing from the error (message,
 * entity, action, issues) reaches the response. Anything not listed returns `undefined` and becomes a plain 500.
 */
export function mapRepoError(error: unknown): { status: number; code: string } | undefined {
  if (!(error instanceof RepoError)) return undefined;
  switch (error.code) {
    case 'not_found':
      return { status: 404, code: 'not_found' };
    case 'forbidden':
      return { status: 403, code: 'forbidden' };
    case 'validation':
      return { status: 400, code: 'invalid_body' };
    case 'conflict': {
      const constraint = error instanceof ConflictError ? error.constraint : undefined;
      const named =
        constraint !== undefined && Object.hasOwn(CONFLICT_CODES, constraint)
          ? CONFLICT_CODES[constraint]
          : undefined;
      return { status: 409, code: named ?? 'conflict' };
    }
    // M2c-3. `reauth_required` shares the status of `forbidden` (403): the CODE is what tells a client that signing in
    // again would help, so clients and tests must switch on the code (proposed A40). `org_busy` carries no Retry-After:
    // the API never retries (M2c-2 decision). A `last_owner` refusal changed nothing.
    case 'last_owner':
      return { status: 409, code: 'last_owner' };
    case 'reauth_required':
      return { status: 403, code: 'reauth_required' };
    case 'org_busy':
      return { status: 503, code: 'org_busy' };
    default:
      return undefined;
  }
}

interface HttpishError {
  readonly status?: unknown;
  readonly type?: unknown;
  readonly code?: unknown;
}

/**
 * The last layer: a fixed body, never `err.message` or a stack. V8's JSON.parse messages quote part of the input,
 * so a message can carry a password from a malformed body; the log gets the error's name, status and code only.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const detail: HttpishError = typeof err === 'object' && err !== null ? err : {};
    const status =
      detail.status === 400 || detail.status === 413 || detail.status === 415 ? detail.status : 500;
    const code =
      status === 400
        ? 'bad_request'
        : status === 413
          ? 'payload_too_large'
          : status === 415
            ? 'unsupported_media_type'
            : 'internal_error';
    const line = {
      reqId: requestIdOf(res),
      errName: err instanceof Error ? err.name : typeof err,
      errCode:
        typeof detail.type === 'string'
          ? detail.type
          : typeof detail.code === 'string'
            ? detail.code
            : undefined,
      status,
    };
    if (status === 500) logger.error(line, 'unhandled error');
    else logger.warn(line, 'rejected request');
    sendError(res, status, code);
  };
}
