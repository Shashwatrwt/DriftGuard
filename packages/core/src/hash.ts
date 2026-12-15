import { createHash } from 'node:crypto';

import { canonicalJson } from './canonical-json.js';
import type { GateMode } from './enums.js';
import type { JsonValue } from './json.js';
import type { CaseCheck } from './schemas.js';

export interface CaseContent {
  input: JsonValue;
  expected?: JsonValue | null | undefined;
  checks: readonly CaseCheck[];
  gateMode: GateMode;
  tags: readonly string[];
}

export interface SuitePair {
  caseId: string;
  contentHash: string;
}

/** SHA-256 of the UTF-8 text, as lowercase hex. */
export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * `cases.content_hash` (spec §3.A): covers input, expected, checks, gate_mode and tags. It deliberately does
 * not cover the case key or revision (identity, not content). Tags are a set; check order is significant.
 */
export function caseContentHash(content: CaseContent): string {
  return sha256Hex(
    canonicalJson({
      input: content.input,
      expected: content.expected ?? null,
      checks: content.checks,
      gate_mode: content.gateMode,
      tags: [...new Set(content.tags)].sort(),
    }),
  );
}

/** `agent_versions.config_hash`: same config, same hash, whatever the key order. */
export function configHash(config: unknown): string {
  return sha256Hex(canonicalJson(config));
}

/**
 * `runs.suite_hash` (spec §3.3): SHA-256 of the canonical JSON of the `[case_id, content_hash]` pairs sorted by
 * case id. Two runs are fully paired iff their suite hashes are equal. Repeats, retirement, mode and agent
 * version are not part of it.
 */
export function suiteHash(pairs: readonly SuitePair[]): string {
  if (pairs.length === 0) throw new RangeError('suiteHash: a suite needs at least one case');
  const sorted = [...pairs].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0,
  );
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i]?.caseId === sorted[i - 1]?.caseId) {
      throw new RangeError(`suiteHash: duplicate case id ${sorted[i]?.caseId ?? ''}`);
    }
  }
  return sha256Hex(canonicalJson(sorted.map((p) => [p.caseId, p.contentHash])));
}
