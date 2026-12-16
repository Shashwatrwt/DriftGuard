import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ValidationError } from '../../src/index.js';
import type { CreateRunInput, HardGateFinding, Run } from '../../src/index.js';
import { openWorld, scoreAttempt, setAttempt } from '../harness/index.js';
import type { World } from '../harness/index.js';

/**
 * Spec §3.A, §8.3 "gate_mode vs tags" (OQ7): gate_mode decides HOW a case is gated, tags say WHAT it is about,
 * and neither is derived from the other. Q4/Q4t see only statistical cases; Q14 sees only hard cases whatever
 * their tags; changing either creates a new revision and a new suite_hash.
 */
let w: World;
let S: World['seed'];
beforeAll(async () => {
  w = await openWorld('gm', { cases: 1, repeats: 1 });
  S = w.seed;
});
afterAll(async () => {
  await w.close();
});

const dataset = (name: string) =>
  w.database.withTenant(
    S.orgId,
    async (r) => (await r.datasets.create({ projectId: S.projectId, name })).id,
  );
const newCase = (
  datasetId: string,
  key: string,
  gateMode: 'statistical' | 'hard',
  tags: string[],
  input: Record<string, unknown> = {},
) =>
  w.database.withTenant(S.orgId, (r) =>
    r.cases.createRevision({ datasetId, key, input: { key, ...input }, gateMode, tags }),
  );
const run = async (datasetId: string, patch: Partial<CreateRunInput> = {}): Promise<Run> =>
  (
    await w.database.withTenant(S.orgId, (r) =>
      r.runs.createRun({
        projectId: S.projectId,
        datasetId,
        agentVersionId: S.agentVersionId,
        mode: 'live',
        repeats: 1,
        trigger: 'manual',
        engineVersion: 'engine-test-1',
        ...patch,
      }),
    )
  ).run;
const attemptOf = async (runId: string, caseId: string) => {
  const attempts = await w.database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(runId));
  const a = attempts.find((x) => x.caseId === caseId);
  if (a === undefined) throw new Error('no attempt');
  return a.id;
};
const findings = (runId: string): Promise<HardGateFinding[]> =>
  w.database.withTenant(S.orgId, (r) => r.scores.hardGateFindings(runId));

describe('all four combinations of gate_mode and tags', () => {
  let ds: string;
  let ids: { sSec: string; sPlain: string; hSec: string; hPlain: string };
  let theRun: Run;

  beforeAll(async () => {
    ds = await dataset('gm-four');
    const sSec = await newCase(ds, 's-sec', 'statistical', ['security']);
    const sPlain = await newCase(ds, 's-plain', 'statistical', []);
    const hSec = await newCase(ds, 'h-sec', 'hard', ['security']);
    const hPlain = await newCase(ds, 'h-plain', 'hard', []);
    for (const c of [sSec, sPlain, hSec, hPlain]) expect(c.created).toBe(true);
    ids = {
      sSec: sSec.case.id,
      sPlain: sPlain.case.id,
      hSec: hSec.case.id,
      hPlain: hPlain.case.id,
    };
    theRun = await run(ds);
    // scores: s-sec 1, s-plain 0 (a FAILING statistical case), h-sec 0 (fails), h-plain: attempt errored
    await scoreAttempt(w.database, S.orgId, await attemptOf(theRun.id, ids.sSec), 'exact_match', 1);
    await scoreAttempt(
      w.database,
      S.orgId,
      await attemptOf(theRun.id, ids.sPlain),
      'exact_match',
      0,
    );
    await scoreAttempt(w.database, S.orgId, await attemptOf(theRun.id, ids.hSec), 'exact_match', 0);
    await setAttempt(w.app, S.orgId, await attemptOf(theRun.id, ids.hPlain), {
      status: 'errored',
      errorKind: 'agent',
    });
  });

  it('every combination inserts, and the two fields are stored independently', async () => {
    const stored = await w.database.withTenant(S.orgId, (r) => r.cases.listLatest(ds));
    expect(stored.map((c) => [c.key, c.gateMode, c.tags])).toEqual([
      ['h-plain', 'hard', []],
      ['h-sec', 'hard', ['security']],
      ['s-plain', 'statistical', []],
      ['s-sec', 'statistical', ['security']],
    ]);
  });

  it('Q4 returns only statistical cases, whatever their tags', async () => {
    const rows = await w.database.withTenant(S.orgId, (r) =>
      r.scores.perCase(theRun.id, 'exact_match'),
    );
    expect(rows).toEqual([
      { caseId: ids.sSec, mean: 1, nRepeats: 1 },
      { caseId: ids.sPlain, mean: 0, nRepeats: 1 },
    ]);
  });

  it('Q4t returns only statistical cases that carry the tag', async () => {
    const rows = await w.database.withTenant(S.orgId, (r) =>
      r.scores.perCase(theRun.id, 'exact_match', { tag: 'security' }),
    );
    expect(rows).toEqual([{ caseId: ids.sSec, mean: 1, nRepeats: 1 }]); // not h-sec: it is hard
    expect(
      await w.database.withTenant(S.orgId, (r) =>
        r.scores.perCase(theRun.id, 'exact_match', { tag: 'nope' }),
      ),
    ).toEqual([]);
  });

  it('Q5 honours the tag filter and the statistical-only rule too', async () => {
    const result = await w.database.withTenant(S.orgId, (r) =>
      r.scores.paired(theRun.id, theRun.id, 'exact_match', { tag: 'security' }),
    );
    expect(result.items.map((i) => i.caseId)).toEqual([ids.sSec]);
  });

  it('Q14 returns only hard cases, regardless of tag, and never a failing statistical case', async () => {
    const found = await findings(theRun.id);
    expect(found.map((f) => [f.caseKey, f.reason, f.checkName])).toEqual([
      ['h-sec', 'check_failed', 'exact_match'],
      ['h-plain', 'attempt_errored', null],
    ]);
    expect(found.some((f) => f.caseId === ids.sPlain)).toBe(false);
  });

  it('rejects a tag that is not clean text or too long', async () => {
    for (const tag of ['a\u0000b', 'a\uD800b', 'x'.repeat(65), '']) {
      await expect(
        w.database.withTenant(S.orgId, (r) => r.scores.perCase(theRun.id, 'exact_match', { tag })),
      ).rejects.toBeInstanceOf(ValidationError);
    }
  });
});

describe('Q14 reasons', () => {
  it('reports errored attempts, failed checks and errored checks of hard cases only, ordered by case then repeat', async () => {
    const ds = await dataset('gm-q14');
    const hErr = (await newCase(ds, 'h1-errored', 'hard', [])).case.id;
    const hCheckErr = (await newCase(ds, 'h2-check-error', 'hard', ['a'])).case.id;
    const hFail = (await newCase(ds, 'h3-failed', 'hard', ['b'])).case.id;
    const hOk = (await newCase(ds, 'h4-ok', 'hard', [])).case.id;
    const sFail = (await newCase(ds, 's1-failed', 'statistical', [])).case.id;
    const r = await run(ds, { repeats: 2 });
    const attempts = await w.database.withTenant(S.orgId, (x) => x.runAttempts.listByRun(r.id));
    const at = (caseId: string, repeat: number) =>
      attempts.find((a) => a.caseId === caseId && a.repeatIndex === repeat)?.id ?? '';
    await setAttempt(w.app, S.orgId, at(hErr, 1), { status: 'errored', errorKind: 'infra' });
    await scoreAttempt(w.database, S.orgId, at(hErr, 0), 'exact_match', 1);
    await scoreAttempt(w.database, S.orgId, at(hCheckErr, 0), 'exact_match', null);
    await scoreAttempt(w.database, S.orgId, at(hCheckErr, 1), 'exact_match', 1);
    await scoreAttempt(w.database, S.orgId, at(hFail, 0), 'exact_match', 0.25, false);
    await scoreAttempt(w.database, S.orgId, at(hFail, 1), 'exact_match', 1, true);
    for (const rep of [0, 1])
      await scoreAttempt(w.database, S.orgId, at(hOk, rep), 'exact_match', 1, true);
    for (const rep of [0, 1])
      await scoreAttempt(w.database, S.orgId, at(sFail, rep), 'exact_match', 0, false);

    const found = await findings(r.id);
    expect(found.map((f) => [f.caseKey, f.repeatIndex, f.reason, f.checkName])).toEqual([
      ['h1-errored', 1, 'attempt_errored', null],
      ['h2-check-error', 0, 'check_error', 'exact_match'],
      ['h3-failed', 0, 'check_failed', 'exact_match'],
    ]);
  });

  it('reports an errored attempt once, even when the attempt also carries error results (they are consequences)', async () => {
    const ds = await dataset('gm-q14-once');
    const c = (await newCase(ds, 'h', 'hard', [])).case.id;
    const r = await run(ds);
    const attemptId = await attemptOf(r.id, c);
    await setAttempt(w.app, S.orgId, attemptId, { status: 'errored', errorKind: 'agent' });
    await scoreAttempt(w.database, S.orgId, attemptId, 'exact_match', null); // a check result with status 'error'
    expect((await findings(r.id)).map((f) => [f.caseKey, f.reason, f.checkName])).toEqual([
      ['h', 'attempt_errored', null],
    ]);
  });

  it('is empty for a run whose hard cases all passed, and for an unknown run', async () => {
    const ds = await dataset('gm-q14-ok');
    const c = (await newCase(ds, 'h', 'hard', [])).case.id;
    const r = await run(ds);
    await scoreAttempt(w.database, S.orgId, await attemptOf(r.id, c), 'exact_match', 1, true);
    expect(await findings(r.id)).toEqual([]);
    expect(await findings('00000000-0000-7000-8000-00000000beef')).toEqual([]);
  });
});

describe('changing gate_mode or tags is a new revision with a new content_hash and suite_hash', () => {
  it('flipping the mode, adding a tag, and changing both each create a revision; the tag set ignores order and duplicates', async () => {
    const ds = await dataset('gm-revisions');
    await newCase(ds, 'other', 'statistical', []);
    const v1 = await newCase(ds, 'k', 'statistical', []);
    const hashes = new Map<string, string>();
    hashes.set('v1', (await run(ds)).suiteHash);

    // one revision at a time, each followed by a run: a run pins whatever is latest when it is created
    const v2 = await newCase(ds, 'k', 'hard', []);
    hashes.set('v2', (await run(ds)).suiteHash);
    const v3 = await newCase(ds, 'k', 'hard', ['security']);
    hashes.set('v3', (await run(ds)).suiteHash);
    const v4 = await newCase(ds, 'k', 'statistical', ['security']);
    hashes.set('v4', (await run(ds)).suiteHash);
    for (const [name, v] of [
      ['v2', v2],
      ['v3', v3],
      ['v4', v4],
    ] as const) {
      expect(v.created, name).toBe(true);
    }
    expect([v1, v2, v3, v4].map((v) => v.case.revision)).toEqual([1, 2, 3, 4]);
    expect(new Set([v1, v2, v3, v4].map((v) => v.case.contentHash)).size).toBe(4);
    expect(new Set(hashes.values()).size).toBe(4);

    // same content (tags as a set): no new revision
    const again = await newCase(ds, 'k', 'statistical', ['security', 'security']);
    expect(again.created).toBe(false);
    expect(again.case.id).toBe(v4.case.id);

    // the old revisions are untouched
    const old = await w.database.withTenant(S.orgId, (r) => r.cases.get(v1.case.id));
    expect(old).toEqual(v1.case);
    expect(old?.gateMode).toBe('statistical');
    expect(old?.tags).toEqual([]);
  });
});
