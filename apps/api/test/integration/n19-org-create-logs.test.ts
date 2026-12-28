import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { scrub } from '../../src/logging/logger.js';
import { BODY_LOG_PROBE_PATH, mountBodyLoggingProbe } from '../support/probe-routes.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';
import { postOrg, signedInUser } from '../support/users.js';

/**
 * N19, create-org part (T9, spec §8 N19: "... create-org ..."; the spec names passwords, cookies and tokens, not body
 * fields, so this EXTENDS it, proposed amendment A14). A canary secret in the body of POST /api/orgs must appear in no
 * captured log line for a 201, a 400, a 409 and a 429. POSITIVE CONTROL: a test-only route, mounted through the raw
 * `mountRoutes` seam, deliberately logs its body; the canary then DOES appear in the same capture, so absence above
 * is not an empty-capture artefact. The canary is built so that neither Pino's redaction nor `scrub()` could hide it
 * (under 32 characters, no `@`, no `dgt_`, not under a redacted key): otherwise "absent" would prove only the scrubber.
 */
const next = addressBook(28);
const hex = randomBytes(6).toString('hex');
/** `canary-n19-<12 hex>-<label>`: at most 29 characters, a valid org slug, not matched by any scrubber pattern. */
const canary = (label: string): string => `canary-n19-${hex}-${label}`;
const BASE = `canary-n19-${hex}`;

let stack: Stack;
const statuses: Record<string, number> = {};
let orgLines: string[] = [];
let controlLines: string[] = [];
let controlStatus = 0;

beforeAll(async () => {
  stack = await openStack({
    mountRoutes: (app) => {
      mountBodyLoggingProbe(app, () => stack.logger);
    },
  });

  // 201 and 400s: one user (3 attempts of the limit of 5)
  const writer = await signedInUser(stack, next());
  statuses.created = (
    await postOrg(stack, writer, { slug: canary('ok-s'), name: canary('ok-n') })
  ).status;
  statuses.unknownKey = (
    await postOrg(stack, writer, {
      slug: 'valid-slug-x',
      name: 'ok',
      [canary('bad-k')]: canary('bad-v'),
    })
  ).status;
  statuses.badSlug = (
    await postOrg(stack, writer, { slug: `${canary('bad-s')}!`, name: canary('bad-n') })
  ).status;

  // 409: another user asks for the slug the first one took
  const rival = await signedInUser(stack, next());
  statuses.conflict = (
    await postOrg(stack, rival, { slug: canary('ok-s'), name: canary('dup-n') })
  ).status;

  // 429: a user who has spent the quota sends the canary as well
  const spender = await signedInUser(stack, next());
  for (let i = 0; i < 5; i += 1) {
    await postOrg(stack, spender, { slug: `n19-${randomBytes(6).toString('hex')}`, name: 'quota' });
  }
  statuses.limited = (
    await postOrg(stack, spender, { slug: canary('lim-s'), name: canary('lim-n') })
  ).status;

  orgLines = [...stack.logs.lines];

  // the positive control, into the SAME capture
  const control = await stack.json(
    'POST',
    BODY_LOG_PROBE_PATH,
    { slug: canary('pos-s'), name: canary('pos-n') },
    { from: next() },
  );
  controlStatus = control.status;
  controlLines = stack.logs.lines.slice(orgLines.length);
});
afterAll(async () => {
  await stack.close();
});

describe('N19 create-org: the canary is in no log line', () => {
  it('each case produced the outcome it is named for (so the canary really travelled that path)', () => {
    expect(statuses).toEqual({
      created: 201,
      unknownKey: 400,
      badSlug: 400,
      conflict: 409,
      limited: 429,
    });
  });

  it('the capture is not empty: one request line per attempt, with every one of the four statuses', () => {
    const lines = orgLines.map((line) => JSON.parse(line) as Record<string, unknown>);
    const orgRequests = lines.filter((r) => r.msg === 'request' && r.path === '/api/orgs');
    const byStatus: Record<string, number> = {};
    for (const r of orgRequests) byStatus[String(r.status)] = (byStatus[String(r.status)] ?? 0) + 1;
    // writer: 201 + 400 + 400; rival: 409; spender: 5 x 201 then 429
    expect(byStatus).toEqual({ '201': 6, '400': 2, '409': 1, '429': 1 });
  });

  it('no canary (each label, the common prefix, the random part) appears anywhere in the lines captured so far', () => {
    const all = orgLines.join('\n');
    expect(orgLines.length).toBeGreaterThan(10);
    for (const label of [
      'ok-s',
      'ok-n',
      'bad-k',
      'bad-v',
      'bad-s',
      'bad-n',
      'dup-n',
      'lim-s',
      'lim-n',
    ]) {
      expect(all, canary(label)).not.toContain(canary(label));
    }
    expect(all).not.toContain(BASE);
    expect(all).not.toContain(hex);
  });
});

describe('N19 create-org: positive control (the capture can show a body when a route logs one)', () => {
  it('the control route answered, and the canary appears in the same capture', () => {
    expect(controlStatus).toBe(200);
    const joined = controlLines.join('\n');
    expect(joined).toContain(canary('pos-s'));
    expect(joined).toContain(canary('pos-n'));
  });

  it('the canary is not one the scrubber or the redaction would hide (so absence elsewhere is the logger discipline)', () => {
    expect(scrub(canary('pos-n'))).toBe(canary('pos-n'));
    expect(canary('pos-n').length).toBeLessThan(32);
    const record = controlLines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .find((r) => r.msg === 'n19 body probe');
    expect(record).toBeDefined();
    expect(JSON.stringify(record)).not.toContain('[Redacted]');
    expect(JSON.stringify(record)).not.toContain('[redacted]');
  });
});
