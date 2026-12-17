import { err, ok } from '@driftguard/core';
import type { Result } from '@driftguard/core';
import { z } from 'zod';

import type { InputClass, InputError, InputIssue, Scale } from './types.js';

/** The M1 run cap (MAX_PLANNED_ATTEMPTS): more cases than this cannot exist (spec §2). */
export const MAX_CASES = 100_000;
/** |d_i| above this counts as a non-zero difference; also the binary snapping tolerance (spec §8.2). */
export const NONZERO_TOLERANCE = 1e-9;

const sideSchema = z
  .object({
    mean: z.number(),
    nRepeats: z.number().int().min(1).max(MAX_CASES),
  })
  .nullable();

const itemSchema = z.object({
  caseId: z.string().min(1).max(200),
  baseline: sideSchema,
  candidate: sideSchema,
});

export const pairedInputSchema = z.object({
  scale: z.enum(['binary', 'continuous']),
  items: z.array(itemSchema).max(MAX_CASES),
  delta: z.number().gt(0).lt(1),
});

export type PairedInput = z.input<typeof pairedInputSchema>;

/** One paired case after validation, in the canonical order (sorted by caseId). */
export interface PreparedCases {
  scale: Scale;
  inputClass: InputClass;
  delta: number;
  n: number;
  ids: string[];
  /** d_i = candidate mean − baseline mean, in id order. */
  d: Float64Array;
  baselineMean: Float64Array;
  candidateMean: Float64Array;
  baselineRepeats: Int32Array;
  candidateRepeats: Int32Array;
  nBaselineOnly: number;
  nCandidateOnly: number;
}

const compareIds = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function zodIssues(error: z.ZodError): InputIssue[] {
  return error.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message }));
}

/**
 * Validates and canonicalises the input (spec §2): Zod shape, unique ids, means in [0, 1] (tolerance 1e-9, then
 * clamped), binary means snapped to `round(mean·r)/r`. Unpaired items are counted, not used. Paired items are
 * sorted by case id, which is what makes every later sum independent of the order of `items`.
 */
export function prepare(raw: unknown): Result<PreparedCases, InputError> {
  const parsed = pairedInputSchema.safeParse(raw);
  if (!parsed.success) return err({ code: 'invalid_input', issues: zodIssues(parsed.error) });
  const { scale, items, delta } = parsed.data;

  const seen = new Set<string>();
  const issues: InputIssue[] = [];
  const paired: { id: string; b: number; c: number; rb: number; rc: number }[] = [];
  let nBaselineOnly = 0;
  let nCandidateOnly = 0;

  items.forEach((item, index) => {
    if (seen.has(item.caseId)) {
      issues.push({ path: `items.${String(index)}.caseId`, message: 'duplicate case id' });
      return;
    }
    seen.add(item.caseId);
    const sides: [string, { mean: number; nRepeats: number } | null][] = [
      ['baseline', item.baseline],
      ['candidate', item.candidate],
    ];
    const means: number[] = [];
    for (const [name, side] of sides) {
      if (side === null) continue;
      let mean = side.mean;
      if (mean < -NONZERO_TOLERANCE || mean > 1 + NONZERO_TOLERANCE) {
        issues.push({
          path: `items.${String(index)}.${name}.mean`,
          message: 'mean must be in [0, 1]',
        });
        return;
      }
      mean = Math.min(1, Math.max(0, mean));
      if (scale === 'binary') {
        const successes = mean * side.nRepeats;
        const rounded = Math.round(successes);
        if (Math.abs(successes - rounded) > NONZERO_TOLERANCE) {
          issues.push({
            path: `items.${String(index)}.${name}.mean`,
            message: 'binary scale: mean × nRepeats must be an integer',
          });
          return;
        }
        mean = rounded / side.nRepeats;
      }
      means.push(mean);
    }
    if (item.baseline === null && item.candidate === null) {
      issues.push({ path: `items.${String(index)}`, message: 'both sides are null' });
    } else if (item.candidate === null) {
      nBaselineOnly++;
    } else if (item.baseline === null) {
      nCandidateOnly++;
    } else {
      paired.push({
        id: item.caseId,
        b: means[0] ?? 0,
        c: means[1] ?? 0,
        rb: item.baseline.nRepeats,
        rc: item.candidate.nRepeats,
      });
    }
  });
  if (issues.length > 0) return err({ code: 'invalid_input', issues: issues.slice(0, 20) });

  paired.sort((x, y) => compareIds(x.id, y.id));
  const n = paired.length;
  const d = new Float64Array(n);
  const baselineMean = new Float64Array(n);
  const candidateMean = new Float64Array(n);
  const baselineRepeats = new Int32Array(n);
  const candidateRepeats = new Int32Array(n);
  paired.forEach((p, i) => {
    baselineMean[i] = p.b;
    candidateMean[i] = p.c;
    d[i] = p.c - p.b;
    baselineRepeats[i] = p.rb;
    candidateRepeats[i] = p.rc;
  });
  const allSingle = paired.every((p) => p.rb === 1 && p.rc === 1);
  return ok({
    scale,
    inputClass: scale === 'binary' && n > 0 && allSingle ? 'A' : 'B',
    delta,
    n,
    ids: paired.map((p) => p.id),
    d,
    baselineMean,
    candidateMean,
    baselineRepeats,
    candidateRepeats,
    nBaselineOnly,
    nCandidateOnly,
  });
}
