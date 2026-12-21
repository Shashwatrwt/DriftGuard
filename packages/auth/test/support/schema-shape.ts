import { getTableConfig } from 'drizzle-orm/pg-core';
import type { PgTable } from 'drizzle-orm/pg-core';

/**
 * Structural description of a Drizzle table, independent of how the file that defines it is formatted.
 * Used by the schema-drift test (M2 spec §3.1 amendment, §9 M2a-2): `auth generate` output must equal the
 * committed schema except for the reviewed deviation list, and nothing else.
 */
export interface ColumnShape {
  readonly sqlType: string;
  readonly notNull: boolean;
  /** `.defaultNow()` and friends: a default the database applies. */
  readonly hasDbDefault: boolean;
  /** `$onUpdate(...)`: a value the application supplies on UPDATE. */
  readonly hasOnUpdate: boolean;
  readonly primary: boolean;
  readonly unique: string | null; // constraint name, or null
}

export interface ForeignKeyShape {
  readonly name: string;
  readonly columns: readonly string[];
  readonly foreignTable: string;
  readonly foreignColumns: readonly string[];
  readonly onDelete: string | null;
  readonly onUpdate: string | null;
}

export interface IndexShape {
  readonly name: string;
  readonly columns: readonly string[];
  readonly unique: boolean;
}

export interface TableShape {
  readonly name: string;
  readonly columns: Readonly<Record<string, ColumnShape>>;
  readonly foreignKeys: readonly ForeignKeyShape[];
  readonly indexes: readonly IndexShape[];
  readonly uniqueConstraints: readonly { name: string; columns: readonly string[] }[];
}

/** Export identifier -> shape, for every table exported by a module (relations and other exports are skipped). */
export type SchemaShape = Readonly<Record<string, TableShape>>;

const IS_DRIZZLE_TABLE = Symbol.for('drizzle:IsDrizzleTable');

function isTable(value: unknown): value is PgTable {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<symbol, unknown>)[IS_DRIZZLE_TABLE] === true
  );
}

export function shapeOf(moduleExports: Record<string, unknown>): SchemaShape {
  const shape: Record<string, TableShape> = {};
  for (const [identifier, value] of Object.entries(moduleExports)) {
    if (!isTable(value)) continue;
    const config = getTableConfig(value);
    const columns: Record<string, ColumnShape> = {};
    for (const column of config.columns) {
      columns[column.name] = {
        sqlType: column.getSQLType(),
        notNull: column.notNull,
        hasDbDefault: column.default !== undefined,
        hasOnUpdate: column.onUpdateFn !== undefined,
        primary: column.primary,
        unique: column.isUnique ? (column.uniqueName ?? '(unnamed)') : null,
      };
    }
    shape[identifier] = {
      name: config.name,
      columns,
      foreignKeys: config.foreignKeys
        .map((fk) => {
          const ref = fk.reference();
          return {
            name: fk.getName(),
            columns: ref.columns.map((c) => c.name),
            foreignTable: getTableConfig(ref.foreignTable).name,
            foreignColumns: ref.foreignColumns.map((c) => c.name),
            onDelete: fk.onDelete ?? null,
            onUpdate: fk.onUpdate ?? null,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
      indexes: config.indexes
        .map((index) => ({
          name: index.config.name ?? '(unnamed)',
          columns: index.config.columns.map((c) =>
            'name' in c ? (c.name ?? '(unnamed)') : '(expression)',
          ),
          unique: index.config.unique,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      uniqueConstraints: config.uniqueConstraints
        .map((u) => ({ name: u.name ?? '(unnamed)', columns: u.columns.map((c) => c.name) }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  }
  return shape;
}

/**
 * The reviewed deviations from `auth generate` (spec §3.1 amendment 2026-12-20, ADR 0015). Each is an exact
 * statement, not a pattern: a column listed here must have exactly the generated type named, and anything
 * else is reported as a difference.
 */
export const UUID_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  auth_users: ['id'],
  auth_sessions: ['id', 'user_id'],
  auth_accounts: ['id', 'user_id'],
  auth_verifications: ['id'],
};
/** Deviation 3 is not a difference from the generator (it emits CASCADE); it is the reviewed set of FKs allowed to cascade. */
export const CASCADE_FOREIGN_KEYS: readonly string[] = [
  'auth_accounts_user_id_auth_users_id_fk',
  'auth_sessions_user_id_auth_users_id_fk',
];

/**
 * Rewrites the generator's output into what the committed schema is allowed to be: deviation 1 (`text` ->
 * `uuid` for the listed columns) and deviation 2 (`timestamp` -> `timestamp with time zone`, every date
 * column). Returns the rewritten shape; a column that does not have the generated type the deviation
 * expects is left untouched, so the comparison reports it.
 */
export function applyReviewedDeviations(generated: SchemaShape): SchemaShape {
  const out: Record<string, TableShape> = {};
  for (const [identifier, table] of Object.entries(generated)) {
    const columns: Record<string, ColumnShape> = {};
    for (const [name, column] of Object.entries(table.columns)) {
      let sqlType = column.sqlType;
      if (sqlType === 'timestamp') sqlType = 'timestamp with time zone';
      if (sqlType === 'text' && UUID_COLUMNS[identifier]?.includes(name) === true) sqlType = 'uuid';
      columns[name] = { ...column, sqlType };
    }
    out[identifier] = { ...table, columns };
  }
  return out;
}

/** Human-readable differences; empty means equal. Order of tables, columns and indexes is not significant. */
export function diffShapes(expected: SchemaShape, actual: SchemaShape): string[] {
  const problems: string[] = [];
  const identifiers = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const identifier of [...identifiers].sort()) {
    const e = expected[identifier];
    const a = actual[identifier];
    if (e === undefined) {
      problems.push(`${identifier}: table exists only in the committed schema`);
      continue;
    }
    if (a === undefined) {
      problems.push(`${identifier}: table exists only in the generated schema`);
      continue;
    }
    if (e.name !== a.name) problems.push(`${identifier}: table name ${e.name} vs ${a.name}`);
    const columnNames = new Set([...Object.keys(e.columns), ...Object.keys(a.columns)]);
    for (const column of [...columnNames].sort()) {
      const ec = e.columns[column];
      const ac = a.columns[column];
      if (ec === undefined) problems.push(`${identifier}.${column}: only in the committed schema`);
      else if (ac === undefined)
        problems.push(`${identifier}.${column}: only in the generated schema`);
      else
        for (const key of Object.keys(ec) as (keyof ColumnShape)[]) {
          if (ec[key] !== ac[key])
            problems.push(
              `${identifier}.${column}.${key}: generated ${String(ec[key])}, committed ${String(ac[key])}`,
            );
        }
    }
    for (const kind of ['foreignKeys', 'indexes', 'uniqueConstraints'] as const) {
      const ej = JSON.stringify(e[kind]);
      const aj = JSON.stringify(a[kind]);
      if (ej !== aj) problems.push(`${identifier}.${kind}: generated ${ej}, committed ${aj}`);
    }
  }
  return problems;
}

/**
 * Deviation 3 as a check on the committed schema: exactly the two reviewed foreign keys cascade, no other
 * foreign key anywhere does (M1 D5 is RESTRICT everywhere else).
 */
export function cascadeProblems(committed: SchemaShape): string[] {
  const cascading = Object.values(committed)
    .flatMap((t) => t.foreignKeys)
    .filter((fk) => fk.onDelete === 'cascade')
    .map((fk) => fk.name)
    .sort();
  const expected = [...CASCADE_FOREIGN_KEYS].sort();
  return JSON.stringify(cascading) === JSON.stringify(expected)
    ? []
    : [
        `cascading foreign keys are ${JSON.stringify(cascading)}, reviewed list is ${JSON.stringify(expected)}`,
      ];
}
