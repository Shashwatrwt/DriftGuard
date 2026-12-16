import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUDIT_RULES, PROJECT_RULE_TABLES } from '../../src/audit/audit.js';
import { createTestDatabase } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * SP6 (spec §8.5): a table that holds two or more foreign keys to DISTINCT project-owned tables can mix
 * projects, and the database cannot prevent that (org-only tenancy, ADR 0007). Each such table must have a
 * project-consistency rule in the audit registry; adding one without a rule fails this test.
 *
 * "Project-owned" is derived from the catalog, not listed by hand: a table with a foreign-key path to
 * `projects`, excluding `projects` itself.
 */
let db: TestDb;
let client: pg.Client;

beforeAll(async () => {
  db = await createTestDatabase();
  client = new pg.Client({ connectionString: db.ownerUrl });
  await client.connect();
});
afterAll(async () => {
  await client.end();
  await db.drop();
});

async function foreignKeyEdges(): Promise<[child: string, parent: string][]> {
  const { rows } = await client.query<{ child: string; parent: string }>(`
    SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND n.nspname = 'public'`);
  return rows.map((r) => [r.child, r.parent]);
}

function projectOwned(edges: [string, string][]): Set<string> {
  const owned = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const [child, parent] of edges) {
      if (
        child !== 'projects' &&
        (parent === 'projects' || owned.has(parent)) &&
        !owned.has(child)
      ) {
        owned.add(child);
        grew = true;
      }
    }
  }
  return owned;
}

describe('SP6: the audit registry covers every table that can mix projects', () => {
  it('derives a sensible project-owned set (guards the derivation against going empty)', async () => {
    const owned = projectOwned(await foreignKeyEdges());
    for (const t of [
      'datasets',
      'cases',
      'agents',
      'agent_versions',
      'runs',
      'run_attempts',
      'results',
    ]) {
      expect(owned.has(t), t).toBe(true);
    }
    expect(owned.has('orgs')).toBe(false);
    expect(owned.has('projects')).toBe(false);
  });

  it('tables with >= 2 FKs to distinct project-owned tables are exactly the tables that have a rule', async () => {
    const edges = await foreignKeyEdges();
    const owned = projectOwned(edges);
    const parentsByChild = new Map<string, Set<string>>();
    for (const [child, parent] of edges) {
      if (!owned.has(parent) || !owned.has(child)) continue;
      parentsByChild.set(child, (parentsByChild.get(child) ?? new Set()).add(parent));
    }
    const needRules = [...parentsByChild]
      .filter(([, parents]) => parents.size >= 2)
      .map(([child]) => child)
      .sort();
    expect(needRules).toEqual(Object.keys(PROJECT_RULE_TABLES).sort());
  });

  it('every listed rule exists in the registry and targets that table', () => {
    for (const [table, ids] of Object.entries(PROJECT_RULE_TABLES)) {
      expect(ids.length, table).toBeGreaterThan(0);
      for (const id of ids) {
        expect(AUDIT_RULES.find((r) => r.id === id)?.table, `${id} on ${table}`).toBe(table);
      }
    }
  });
});
