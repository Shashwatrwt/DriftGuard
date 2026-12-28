import {
  ConflictError,
  ConstraintViolationError,
  ForbiddenError,
  FreshSessionRequiredError,
  LastOwnerError,
  NotFoundError,
  OrgBusyError,
  ValidationError,
} from '@driftguard/db';
import { describe, expect, it } from 'vitest';

import { mapRepoError } from '../../src/http/errors.js';

/**
 * `mapRepoError` (M2c-3): domain errors to a status and a FIXED code. Written by hand from the contract (ADR 0017 item 44,
 * amendment A28), never from the implementation. `reauth_required` and `forbidden` share status 403, so every row names the
 * CODE: a client (and every test) must switch on the code, not the status.
 */
describe('mapRepoError: the member errors (M2c-3)', () => {
  it.each([
    ['LastOwnerError', new LastOwnerError(), { status: 409, code: 'last_owner' }],
    [
      'FreshSessionRequiredError',
      new FreshSessionRequiredError(),
      { status: 403, code: 'reauth_required' },
    ],
    ['OrgBusyError', new OrgBusyError(), { status: 503, code: 'org_busy' }],
  ])('%s maps to its own status and code', (_name, error, expected) => {
    expect(mapRepoError(error)).toEqual(expected);
  });
});

describe('mapRepoError: what was already mapped keeps its answer (regression pins)', () => {
  it.each([
    ['NotFoundError', new NotFoundError('member'), { status: 404, code: 'not_found' }],
    ['ForbiddenError', new ForbiddenError('member:remove'), { status: 403, code: 'forbidden' }],
    ['ValidationError', new ValidationError('x'), { status: 400, code: 'invalid_body' }],
    [
      'ConflictError without a constraint (the compare-and-set)',
      new ConflictError('the membership changed concurrently'),
      { status: 409, code: 'conflict' },
    ],
    [
      'ConflictError on the org slug',
      new ConflictError('x', 'orgs_slug_unique'),
      { status: 409, code: 'slug_taken' },
    ],
    [
      'ConflictError on the project slug',
      new ConflictError('x', 'projects_org_slug_unique'),
      { status: 409, code: 'project_slug_taken' },
    ],
    [
      'ConflictError whose constraint is a prototype key',
      new ConflictError('x', 'constructor'),
      { status: 409, code: 'conflict' },
    ],
  ])('%s', (_name, error, expected) => {
    expect(mapRepoError(error)).toEqual(expected);
  });

  it('an error that is not mapped stays unmapped (a plain 500 upstream), so a new class never gets a code by accident', () => {
    expect(mapRepoError(new Error('boom'))).toBeUndefined();
    expect(mapRepoError('LastOwnerError')).toBeUndefined();
    expect(mapRepoError(new ConstraintViolationError('x', 'some_check'))).toBeUndefined();
  });

  it('the answer carries a status and a code and nothing else (no message, entity, action or constraint)', () => {
    for (const error of [
      new LastOwnerError(),
      new FreshSessionRequiredError(),
      new OrgBusyError(),
      new ForbiddenError('member:remove'),
      new NotFoundError('member', 'secret-detail'),
    ]) {
      expect(Object.keys(mapRepoError(error) ?? {}).sort(), error.name).toEqual(['code', 'status']);
    }
  });
});
