import * as committed from '@driftguard/db/auth-schema';
import { describe, expect, it } from 'vitest';

import {
  applyReviewedDeviations,
  cascadeProblems,
  diffShapes,
  shapeOf,
} from '../support/schema-shape.js';
import type { ColumnShape, SchemaShape, TableShape } from '../support/schema-shape.js';

/**
 * The comparator behind the drift test must be able to FAIL. Each case below takes the committed schema, turns it
 * into what `auth generate` would plausibly emit (reverse of the reviewed deviations), makes one change, and
 * expects a reported difference. A comparator that cannot fail would make the drift test vacuous.
 */
const real = shapeOf(committed);

/** What the generator emits for the committed schema: text ids and zone-less timestamps. */
function asGenerated(shape: SchemaShape): SchemaShape {
  const out: Record<string, TableShape> = {};
  for (const [identifier, table] of Object.entries(shape)) {
    const columns: Record<string, ColumnShape> = {};
    for (const [name, column] of Object.entries(table.columns)) {
      let sqlType = column.sqlType;
      if (sqlType === 'timestamp with time zone') sqlType = 'timestamp';
      if (sqlType === 'uuid') sqlType = 'text';
      columns[name] = { ...column, sqlType };
    }
    out[identifier] = { ...table, columns };
  }
  return out;
}

function withColumn(
  shape: SchemaShape,
  table: string,
  column: string,
  change: Partial<ColumnShape> | null,
): SchemaShape {
  const t = shape[table];
  if (t === undefined) throw new Error(`no table ${table}`);
  const columns: Record<string, ColumnShape> = Object.fromEntries(
    Object.entries(t.columns).filter(([name]) => change !== null || name !== column),
  );
  if (change !== null) {
    const base = columns[column] ?? {
      sqlType: 'text',
      notNull: false,
      hasDbDefault: false,
      hasOnUpdate: false,
      primary: false,
      unique: null,
    };
    columns[column] = { ...base, ...change };
  }
  return { ...shape, [table]: { ...t, columns } };
}

describe('schema comparator', () => {
  it('sees all four auth tables in the committed schema (not vacuous)', () => {
    expect(Object.keys(real).sort()).toEqual([
      'auth_accounts',
      'auth_sessions',
      'auth_users',
      'auth_verifications',
    ]);
    expect(Object.values(real).every((t) => Object.keys(t.columns).length >= 5)).toBe(true);
  });

  it('generator output minus the reviewed deviations equals the committed schema', () => {
    expect(diffShapes(applyReviewedDeviations(asGenerated(real)), real)).toEqual([]);
  });

  it('reports an extra generated column', () => {
    const generated = withColumn(asGenerated(real), 'auth_users', 'two_factor_enabled', {
      sqlType: 'boolean',
    });
    expect(diffShapes(applyReviewedDeviations(generated), real)).toEqual([
      'auth_users.two_factor_enabled: only in the generated schema',
    ]);
  });

  it('reports a column the generator dropped', () => {
    const generated = withColumn(asGenerated(real), 'auth_sessions', 'user_agent', null);
    expect(diffShapes(applyReviewedDeviations(generated), real)).toEqual([
      'auth_sessions.user_agent: only in the committed schema',
    ]);
  });

  it('reports a changed nullability', () => {
    const generated = withColumn(asGenerated(real), 'auth_accounts', 'password', { notNull: true });
    expect(diffShapes(applyReviewedDeviations(generated), real)).toEqual([
      'auth_accounts.password.notNull: generated true, committed false',
    ]);
  });

  it('reports a changed type outside the deviation list', () => {
    // `name` is text in both; a generator change to varchar-like output must not be absorbed by a deviation.
    const generated = withColumn(asGenerated(real), 'auth_users', 'name', { sqlType: 'varchar' });
    expect(diffShapes(applyReviewedDeviations(generated), real)).toEqual([
      'auth_users.name.sqlType: generated varchar, committed text',
    ]);
  });

  it('does not treat an unlisted text column as a uuid deviation', () => {
    // token is text in both and must stay text; if the committed schema made it uuid, that is a real difference.
    const drifted = withColumn(real, 'auth_sessions', 'token', { sqlType: 'uuid' });
    expect(diffShapes(applyReviewedDeviations(asGenerated(real)), drifted)).toEqual([
      'auth_sessions.token.sqlType: generated text, committed uuid',
    ]);
  });

  it('reports a dropped index and a dropped foreign key', () => {
    const t = real.auth_sessions;
    if (t === undefined) throw new Error('missing table');
    const drifted: SchemaShape = {
      ...real,
      auth_sessions: { ...t, indexes: [], foreignKeys: [] },
    };
    const problems = diffShapes(applyReviewedDeviations(asGenerated(real)), drifted);
    expect(problems.map((p) => p.split(':')[0])).toEqual([
      'auth_sessions.foreignKeys',
      'auth_sessions.indexes',
    ]);
  });

  it('reports a table that exists on one side only', () => {
    const rest = Object.fromEntries(
      Object.entries(real).filter(([identifier]) => identifier !== 'auth_verifications'),
    );
    expect(diffShapes(applyReviewedDeviations(asGenerated(real)), rest)).toEqual([
      'auth_verifications: table exists only in the generated schema',
    ]);
  });

  it('cascade check: exactly the two reviewed foreign keys cascade', () => {
    expect(cascadeProblems(real)).toEqual([]);
    const t = real.auth_sessions;
    if (t === undefined) throw new Error('missing table');
    const restricted: SchemaShape = {
      ...real,
      auth_sessions: {
        ...t,
        foreignKeys: t.foreignKeys.map((fk) => ({ ...fk, onDelete: 'restrict' })),
      },
    };
    expect(cascadeProblems(restricted)).toHaveLength(1);
  });
});
