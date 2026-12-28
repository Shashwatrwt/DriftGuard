import { describe, expect, it } from 'vitest';

import {
  AUDIT_RULES,
  PROJECT_RULE_TABLES,
  RECOMPUTED_SUITE_HASH_SQL,
} from '../../src/audit/audit.js';

/**
 * Docker-free checks on the audit rule registry (spec §3.3, §7, §8.5). The rules themselves are exercised
 * against a real database in test/integration/audit*.test.ts.
 */
describe('db:audit rule registry', () => {
  it('has exactly the rules the spec defines, once each', () => {
    expect(AUDIT_RULES.map((r) => r.id).sort()).toEqual([
      'A1',
      'P1',
      'P2',
      'P3',
      'P4',
      'R1',
      'R2',
      'R3',
    ]);
  });

  it('every rule names its table and says what it checks', () => {
    for (const rule of AUDIT_RULES) {
      expect(['runs', 'run_attempts', 'cases', 'orgs']).toContain(rule.table);
      expect(rule.description.length, rule.id).toBeGreaterThan(20);
    }
  });

  it('every SQL rule is a read-only SELECT/WITH that returns org_id and id', () => {
    const sqlRules = AUDIT_RULES.filter((r) => r.sql !== null);
    expect(sqlRules.map((r) => r.id).sort()).toEqual(['A1', 'P1', 'P2', 'P3', 'R1', 'R2', 'R3']);
    for (const rule of sqlRules) {
      const text = rule.sql ?? '';
      expect(text.trimStart(), rule.id).toMatch(/^(SELECT|WITH)\b/i);
      expect(text, rule.id).not.toMatch(
        /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE|GRANT|REVOKE|COPY|SET)\b/i,
      );
      expect(text, rule.id).toMatch(/\borg_id\b/);
      expect(text, rule.id).toMatch(/\bid\b/);
    }
  });

  it('P4 (content_hash) is computed in TypeScript, not SQL: canonical JSON is not reproducible in SQL', () => {
    const p4 = AUDIT_RULES.find((r) => r.id === 'P4');
    expect(p4?.sql).toBeNull();
    expect(p4?.table).toBe('cases');
  });

  it('the suite-hash recomputation uses DISTINCT cases, a C-collation sort and hex output, like core', () => {
    const sql = RECOMPUTED_SUITE_HASH_SQL;
    expect(sql).toMatch(/\bDISTINCT\b/i);
    expect(sql).toMatch(/ORDER BY[^)]*COLLATE\s+"C"/i);
    expect(sql).toMatch(/encode\(\s*sha256\(/i);
    expect(sql).toMatch(/'hex'/i);
    const p3 = AUDIT_RULES.find((r) => r.id === 'P3');
    expect(p3?.sql).toMatch(/COLLATE\s+"C"/i); // rule P3 is built from the same SQL
  });

  it('project-consistency rules map to the tables that carry them, and every id exists in the registry', () => {
    expect(PROJECT_RULE_TABLES).toEqual({ runs: ['R1', 'R2'], run_attempts: ['R3'] });
    for (const [table, ids] of Object.entries(PROJECT_RULE_TABLES)) {
      for (const id of ids) {
        expect(AUDIT_RULES.find((r) => r.id === id)?.table, `${id} on ${table}`).toBe(table);
      }
    }
  });
});
