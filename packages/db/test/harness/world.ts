import pg from 'pg';

import { createDatabase } from '../../src/index.js';
import type { Database } from '../../src/index.js';
import { seedViaRepos } from './fixtures.js';
import type { RepoSeed } from './fixtures.js';
import { createTestDatabase } from './test-db.js';
import type { TestDb } from './test-db.js';

/** One database per test file or scenario: app-role repositories, raw pools for app and owner, one seeded org. */
export interface World {
  db: TestDb;
  database: Database;
  /** driftguard_app, raw SQL (tests may; apps may not). */
  app: pg.Pool;
  /** driftguard_owner: named exceptions only (tamper simulation, RESTRICT test). */
  owner: pg.Pool;
  seed: RepoSeed;
  /** Closes everything and drops the database; runs the SP5 audit guard first (may throw). */
  close(): Promise<void>;
}

export async function openWorld(
  label: string,
  options: { cases?: number; repeats?: number } = {},
): Promise<World> {
  const db = await createTestDatabase();
  const database = createDatabase(db.appUrl, { maxConnections: 4 });
  const app = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  const owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  const seed = await seedViaRepos(database, label, options);
  return {
    db,
    database,
    app,
    owner,
    seed,
    async close() {
      await database.close();
      await app.end();
      await owner.end();
      await db.drop();
    },
  };
}
