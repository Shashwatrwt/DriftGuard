import { AUDIT_RULES, AuditConfigError, runAudit } from './audit.js';

const url = process.env.DATABASE_MIGRATE_URL;
if (url === undefined || url === '') {
  process.stderr.write('db:audit needs DATABASE_MIGRATE_URL, the owner role (see .env.example)\n');
  process.exit(2);
}

try {
  const violations = await runAudit(url);
  for (const v of violations) {
    // Rule, table, tenant, row id and a count-only detail: never the row's content.
    process.stdout.write(
      `${v.rule}  ${v.table}  ${v.orgId}  ${v.id}${v.detail === undefined ? '' : `  ${v.detail}`}\n`,
    );
  }
  process.stdout.write(
    `db:audit: ${String(violations.length)} violations (${String(AUDIT_RULES.length)} rules checked)\n`,
  );
  process.exit(violations.length === 0 ? 0 : 1);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(
    `${error instanceof AuditConfigError ? 'db:audit refused to run' : 'db:audit failed'}: ${message}\n`,
  );
  process.exit(2);
}
