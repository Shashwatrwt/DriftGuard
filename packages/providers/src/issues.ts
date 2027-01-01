import type { ValidationIssue } from './errors.js';

/** Structural subset of a Zod issue: all we read is the path and the code. */
interface RawIssue {
  readonly path: readonly PropertyKey[];
  readonly code: string;
}

const MAX_PATH_CHARS = 200;

/**
 * Reduces Zod issues to `{ path, code }`. The issue `message` is dropped on purpose (it can quote the offending
 * value, for example the keys of an unrecognised object), and so are `keys`, `received` and `expected`. A
 * validation failure must never copy request or response content into an error, a log line or a DLQ row.
 */
export function toValidationIssues(issues: readonly RawIssue[]): ValidationIssue[] {
  return issues.map((issue) => ({
    path: issue.path.map(String).join('.').slice(0, MAX_PATH_CHARS),
    code: issue.code,
  }));
}
