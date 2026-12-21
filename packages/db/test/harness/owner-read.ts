import pg from 'pg';

import { ALL_TABLES } from './tables.js';

/**
 * Read-only row count of one table through the owner URL (BYPASSRLS, so it sees every row), for HTTP-level
 * tests that must prove "nothing was written" without importing a database driver themselves (apps/api may not).
 * The table name is checked against the harness table registry; it is never interpolated unchecked.
 */
export async function countAllRows(ownerUrl: string, table: string): Promise<number> {
  if (!ALL_TABLES.includes(table)) throw new Error(`countAllRows: unknown table ${table}`);
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    await client.query('SET default_transaction_read_only = on');
    const res = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM "${table}"`);
    return Number(res.rows[0]?.n);
  } finally {
    await client.end();
  }
}
