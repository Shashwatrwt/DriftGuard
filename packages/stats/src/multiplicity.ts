import { bcaFitOf } from './analyze.js';
import { bcaUpperLimit } from './methods/bootstrap-bca.js';
import type { CombineResult, ItemAnalysis, Outcome } from './types.js';

/** BCa resolution rule (spec §9): the one-sided level α/K needs at least this many resamples' worth of tail. */
const MIN_TAIL_RESAMPLES = 5;

function worst(outcomes: readonly Outcome[]): Outcome {
  if (outcomes.includes('fail')) return 'fail';
  if (outcomes.includes('inconclusive')) return 'inconclusive';
  return 'pass';
}

function demote(item: ItemAnalysis): ItemAnalysis {
  return { ...item, outcome: 'inconclusive', reasonCode: 'multiplicity_unconfirmed_fail' };
}

/**
 * Combines the statistical items of one verdict (spec §9).
 *
 * - Pass side: intersection–union. Overall `pass` needs every item to pass, each at its own level; no adjustment.
 * - Fail side: Holm over the one-sided p-values of H0_fail. An item the interval rule calls `fail` but Holm does not
 *   reject becomes `inconclusive / multiplicity_unconfirmed_fail`. An item that is not a `fail` candidate has p ≥ α
 *   and sorts after every candidate, so it is treated as p = 1.
 * - Fallback: if a `fail` candidate has an unusable BCa p-value, or α/K is below what B resamples resolve, the whole
 *   family uses Bonferroni on the fail side (item fails iff its upper limit at one-sided level α/K is below −δ).
 *   Bonferroni never rejects more than Holm, so the fallback only costs power.
 * - Overall: worst item, fail > inconclusive > pass.
 */
export function combine(items: readonly ItemAnalysis[]): CombineResult {
  const K = items.length;
  if (K === 0)
    return { outcome: 'inconclusive', items: [], multiplicity: 'none', fallbackReason: null };
  const [only] = items;
  if (K === 1 && only !== undefined) {
    return { outcome: only.outcome, items: [only], multiplicity: 'none', fallbackReason: null };
  }
  const alpha = Math.min(...items.map((i) => i.method.alpha));
  const candidates = items.map((i) => i.outcome === 'fail');

  let fallbackReason: string | null = null;
  for (const [index, item] of items.entries()) {
    if (fallbackReason !== null) break;
    if (!candidates[index] || item.method.id !== 'bca') continue;
    if (item.pFail === null) fallbackReason = item.pFailUnstableReason ?? 'bca_p_value_unavailable';
    else if (alpha / K < MIN_TAIL_RESAMPLES / (item.method.B ?? Infinity)) {
      fallbackReason = 'tail_not_resolved_by_B';
    }
  }

  const confirmed = new Array<boolean>(K).fill(false);
  if (fallbackReason === null) {
    const order = items
      .map((item, index) => ({ index, p: candidates[index] ? (item.pFail ?? 1) : 1 }))
      .sort((a, b) => a.p - b.p || a.index - b.index);
    for (let rank = 0; rank < K; rank++) {
      const entry = order[rank];
      if (entry === undefined || entry.p > alpha / (K - rank)) break;
      confirmed[entry.index] = true;
    }
  } else {
    items.forEach((item, index) => {
      if (!candidates[index]) return;
      if (item.method.id === 'bca') {
        const fit = bcaFitOf(item);
        const upper = fit === undefined ? null : bcaUpperLimit(fit, alpha / K);
        confirmed[index] = upper !== null && upper < -item.tolerance;
      } else {
        confirmed[index] = item.pFail !== null && item.pFail <= alpha / K;
      }
    });
  }

  const adjusted = items.map((item, index) =>
    candidates[index] && !confirmed[index] ? demote(item) : item,
  );
  return {
    outcome: worst(adjusted.map((i) => i.outcome)),
    items: adjusted,
    multiplicity: fallbackReason === null ? 'holm' : 'bonferroni_fallback',
    fallbackReason,
  };
}
