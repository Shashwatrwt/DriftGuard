import type { Statement } from './auth-env.js';

/** What the statements Better Auth issued did, per table. Parsed from the SQL text Drizzle sent. */
export interface TableUsage {
  insertColumns: string[];
  updateColumns: string[];
  deletes: number;
  selects: number;
  selectsForUpdate: number;
}

const empty = (): TableUsage => ({
  insertColumns: [],
  updateColumns: [],
  deletes: 0,
  selects: 0,
  selectsForUpdate: 0,
});

const union = (into: string[], more: string[]): void => {
  for (const c of more) if (!into.includes(c)) into.push(c);
  into.sort();
};

/**
 * Drizzle renders `insert into "t" ("a", "b") values (...)` (every column of the table, with `default` for
 * the unset ones), `update "t" set "a" = $1, "b" = $2 where ...`, `delete from "t" where ...` and
 * `select ... from "t" ... [for update]`.
 */
export function tableUsage(statements: readonly Statement[]): Record<string, TableUsage> {
  const usage: Record<string, TableUsage> = {};
  const of = (table: string): TableUsage => (usage[table] ??= empty());
  for (const { sql } of statements) {
    const text = sql.trim();
    let m = /^insert into "(\w+)" \(([^)]*)\)/i.exec(text);
    if (m?.[1] !== undefined && m[2] !== undefined) {
      union(
        of(m[1]).insertColumns,
        [...m[2].matchAll(/"(\w+)"/g)].map((c) => c[1] ?? ''),
      );
      continue;
    }
    m = /^update "(\w+)" set (.*?)(?: where | returning |$)/is.exec(text);
    if (m?.[1] !== undefined && m[2] !== undefined) {
      union(
        of(m[1]).updateColumns,
        [...m[2].matchAll(/"(\w+)" = /g)].map((c) => c[1] ?? ''),
      );
      continue;
    }
    m = /^delete from "(\w+)"/i.exec(text);
    if (m?.[1] !== undefined) {
      of(m[1]).deletes++;
      continue;
    }
    m = /\bfrom "(\w+)"/i.exec(text);
    if (/^select /i.test(text) && m?.[1] !== undefined) {
      of(m[1]).selects++;
      if (/ for update\b/i.test(text)) of(m[1]).selectsForUpdate++;
    }
  }
  return usage;
}
