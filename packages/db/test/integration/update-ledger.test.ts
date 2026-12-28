import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDatabase } from '../../src/index.js';
import type { Database } from '../../src/index.js';
import { createTestDatabase, rawAppTx, seedUser } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';
import {
  LEDGER_SCHEMA,
  installUpdateLedgerByUrl,
  readUpdateLedgerByUrl,
  snapshotRowsByUrl,
} from '../harness/owner-url.js';

/**
 * The harness itself (M2c-1): the update ledger N03 uses for "exactly the declared UPDATEs". It must (a) record every
 * updated row with the exact set of changed columns, even when the app role issues the UPDATE, and (b) be out of the app
 * role's reach: no read, no write, so tenant code (or a bug) can neither see nor forge an entry.
 */
let db: TestDb;
let app: pg.Pool;
let orgId: string;
let projectId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  const database: Database = createDatabase(db.appUrl, { maxConnections: 2 });
  const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  const userId = await seedUser(auth, 'ledger');
  await auth.end();
  orgId = (await database.createOrgWithOwner(userId, { slug: 'ledger', name: 'Ledger' })).orgId;
  projectId = await database.withTenant(
    orgId,
    async (r) => (await r.projects.create({ slug: 'l', name: 'L' })).id,
  );
  await database.close();
  await installUpdateLedgerByUrl(db.ownerUrl, ['orgs', 'projects']);
});
afterAll(async () => {
  await app.end();
  await db.drop();
});

const appRun = (sql: string, params: unknown[] = []) =>
  rawAppTx(app, { orgId }, (c) => c.query(sql, params).then(() => undefined));

describe('update ledger', () => {
  it('starts empty: the setup itself (inserts) is not an update', async () => {
    expect(await readUpdateLedgerByUrl(db.ownerUrl)).toEqual([]);
  });

  it('records one entry per updated row with the exact, sorted set of changed columns', async () => {
    expect(await appRun('UPDATE orgs SET name = $1 WHERE id = $2', ['renamed', orgId])).toBeNull();
    expect(
      await appRun(`UPDATE projects SET name = 'p2', archived_at = now() WHERE id = $1`, [
        projectId,
      ]),
    ).toBeNull();
    expect(await readUpdateLedgerByUrl(db.ownerUrl)).toEqual([
      { table: 'orgs', rowId: orgId, changed: ['name'] },
      { table: 'projects', rowId: projectId, changed: ['archived_at', 'name'] },
    ]);
  });

  it('a no-op update is an entry with no changed column; a statement touching no row is none', async () => {
    const before = (await readUpdateLedgerByUrl(db.ownerUrl)).length;
    expect(await appRun('UPDATE orgs SET name = name WHERE id = $1', [orgId])).toBeNull();
    expect(
      await appRun('UPDATE orgs SET name = $1 WHERE id = $2', [
        'x',
        '00000000-0000-7000-8000-000000000000',
      ]),
    ).toBeNull();
    const after = await readUpdateLedgerByUrl(db.ownerUrl);
    expect(after.length - before).toBe(1);
    expect(after[after.length - 1]).toEqual({ table: 'orgs', rowId: orgId, changed: [] });
  });

  it('the per-row snapshot keys every row by id and changes only for the updated row', async () => {
    const before = await snapshotRowsByUrl(db.ownerUrl, ['orgs', 'projects']);
    expect(Object.keys(before.orgs ?? {})).toEqual([orgId]);
    await appRun('UPDATE orgs SET name = $1 WHERE id = $2', ['again', orgId]);
    const after = await snapshotRowsByUrl(db.ownerUrl, ['orgs', 'projects']);
    expect(after.orgs?.[orgId]).not.toBe(before.orgs?.[orgId]);
    expect(after.projects).toEqual(before.projects);
  });
});

describe('the ledger is out of the app role reach', () => {
  it.each([
    ['read', `SELECT * FROM ${LEDGER_SCHEMA}.updates`],
    [
      'insert (forge an entry)',
      `INSERT INTO ${LEDGER_SCHEMA}.updates (tbl, row_id, changed) VALUES ('orgs', 'x', '{}')`,
    ],
    ['delete (erase an entry)', `DELETE FROM ${LEDGER_SCHEMA}.updates`],
    ['call the recorder', `SELECT ${LEDGER_SCHEMA}.record()`],
  ])('%s is refused with 42501', async (_name, sql) => {
    expect((await appRun(sql))?.code).toBe('42501');
  });
});
