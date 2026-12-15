// Boundary rules the M1 spec calls for (§6, §14). Kept in their own module so they can be unit-tested with
// ESLint's Linter on code snippets, without type information.

const DRIVER_MESSAGE =
  'Apps reach the database only through @driftguard/db (createDatabase().withTenant). ' +
  'No driver, ORM, schema or deep import (spec §6).';

/**
 * Matches a module specifier that is a database driver, the ORM, or a deep import into @driftguard/db.
 * esquery regexes cannot contain a literal slash, so `.` stands for it (`@driftguard.db[^a-z]` is
 * `@driftguard/db/...` but not the allowed bare `@driftguard/db`).
 */
const FORBIDDEN_SPECIFIER = '^(pg|pg-.*|drizzle-orm.*|@driftguard.db[^a-zA-Z0-9_-].*)$';

/**
 * For everything except packages/db: forbids database drivers, the ORM, and any deep `@driftguard/db/*`
 * import (the package `exports` map already refuses them at runtime; this fails the lint first).
 * Covers static imports, re-exports, dynamic `import()` and `require()`.
 */
export const appBoundary = {
  rules: {
    'no-restricted-imports': [
      'error',
      {
        paths: [
          { name: 'pg', message: DRIVER_MESSAGE },
          { name: 'drizzle-orm', message: DRIVER_MESSAGE },
        ],
        patterns: [
          { group: ['pg-*', 'pg/*', 'drizzle-orm/*', '@driftguard/db/*'], message: DRIVER_MESSAGE },
        ],
      },
    ],
    'no-restricted-syntax': [
      'error',
      {
        selector: `ImportExpression[source.value=/${FORBIDDEN_SPECIFIER}/]`,
        message: DRIVER_MESSAGE,
      },
      {
        selector: `CallExpression[callee.name='require'][arguments.0.value=/${FORBIDDEN_SPECIFIER}/]`,
        message: DRIVER_MESSAGE,
      },
    ],
  },
};

const SESSION_STATE_MESSAGE =
  'Session-level SQL state survives on a pooled connection and leaks the tenant to the next borrower ' +
  '(spec §6, D17). Use SET LOCAL or set_config(..., true) inside withTenant only.';

// `SET [SESSION] app.x | ROLE | SESSION AUTHORIZATION | search_path | row_security` at the start of a statement
// (so `UPDATE t SET role = 1` is fine), and `RESET ROLE|SESSION`.
const SESSION_SET =
  '(^|;)\\s*SET\\s+(SESSION\\s+)?(app\\.\\w+|ROLE\\b|SESSION\\s+AUTHORIZATION\\b|search_path\\b|row_security\\b)';
const SESSION_RESET = '(^|;)\\s*RESET\\s+(ROLE|SESSION)\\b';
// set_config(..., false) in one piece, or the `, false)` tail of a template literal split by ${}.
const SET_CONFIG_FALSE = 'set_config\\s*\\([^)]*,\\s*false\\s*\\)';
const FALSE_TAIL = '^\\s*,\\s*false\\s*\\)';
const SET_CONFIG_CALL = 'set_config\\s*\\(';

/** `strings` match both string literals and the text parts of template literals (sql`...`). */
const onStrings = (regex, message) => [
  { selector: `Literal[value=/${regex}/i]`, message },
  { selector: `TemplateElement[value.raw=/${regex}/i]`, message },
];

/**
 * For packages/db `src`. `allowSetConfig: false` forbids `set_config(` entirely (a regex cannot see a third
 * argument that sits after a `${}` interpolation); `true` is for the single file that sets the tenant, where
 * only an explicit `false` is rejected and the P6a unit test pins the third argument to `true`.
 */
export function sqlGuard({ allowSetConfig }) {
  return {
    rules: {
      'no-restricted-syntax': [
        'error',
        ...onStrings(SESSION_SET, SESSION_STATE_MESSAGE),
        ...onStrings(SESSION_RESET, SESSION_STATE_MESSAGE),
        ...onStrings(SET_CONFIG_FALSE, SESSION_STATE_MESSAGE),
        ...onStrings(FALSE_TAIL, SESSION_STATE_MESSAGE),
        ...(allowSetConfig
          ? []
          : onStrings(
              SET_CONFIG_CALL,
              'set_config() is allowed only in src/tenant/with-tenant.ts, with is_local = true (spec §6).',
            )),
      ],
    },
  };
}
