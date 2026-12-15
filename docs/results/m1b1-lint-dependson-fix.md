# Fix: `lint` task lacked `dependsOn: ["^build"]` (2026-12-15)

All output below was produced in this session. Paths: `/home/shashwat/DriftGuard` -> `<repo>`. Output is ANSI-stripped; the BEFORE listing is truncated to the summary and the line-290 entry.

## Findings

1. Root cause (CI): `turbo.json` `lint` had no `dependsOn`, so `@driftguard/db` was linted while `@driftguard/core` (consumed via `exports.types -> ./dist/index.d.ts`) was not built. Type-aware ESLint saw error types -> 83 errors. Fix: `"lint": { "dependsOn": ["^build"] }`.
2. Second cause (local repro only): `rm -rf packages/*/dist` leaves `tsconfig.build.tsbuildinfo` in the package root. With `composite: true`, tsc treats the project as up to date and emits nothing, so core:build "succeeds" with an empty `dist`; lint kept failing with the same 83 errors after fix 1. A fresh CI checkout has no tsbuildinfo (it is gitignored), so this did not cause the CI failure. Fix: `tsBuildInfoFile: "dist/.tsbuildinfo"` in `packages/{core,db}/tsconfig.build.json`, so deleting `dist` also deletes the incremental state.
3. Other tasks with the same gap: none. `build`, `typecheck`, `test:unit`, `test:integration` all have `dependsOn: ["^build"]`; `lint` was the only one. (`db:*` scripts and `format` are not turbo tasks.)
4. `repositories.test.ts` "unnecessary type assertion" (reported at `packages/db/test/integration/repositories.test.ts:290`): NOT real. With types resolved, lint exits 0 with no such error. The test file was not changed.

## BEFORE (turbo.json unchanged, dist deleted): `pnpm exec turbo run lint --force`

```
@driftguard/db:lint:   290:26  error  This assertion is unnecessary since the receiver accepts the original type of the expression  @typescript-eslint/no-unnecessary-type-assertion
@driftguard/db:lint: ✖ 83 problems (83 errors, 0 warnings)
 Tasks:    1 successful, 2 total
Failed:    @driftguard/db#lint
```

## Intermediate: fix 1 only, dist deleted but tsbuildinfo left (still fails, see finding 2)

```
@driftguard/core:build: cache bypass, force executing 73b3cf21b5c45164
@driftguard/core:build: $ tsc -p tsconfig.build.json
@driftguard/db:lint: ✖ 83 problems (83 errors, 0 warnings)
 Tasks:    2 successful, 3 total
```

## AFTER (both fixes), each step starting from deleted packages/*/dist and *.tsbuildinfo

```
################ $ pnpm format:check
[exit=0]
################ $ pnpm exec turbo run lint --force
@driftguard/core:build: $ tsc -p tsconfig.build.json
@driftguard/db:lint: $ eslint . --max-warnings 0
 Tasks:    3 successful, 3 total
[exit=0]
################ $ pnpm exec turbo run typecheck --force
@driftguard/core:build: $ tsc -p tsconfig.build.json
 Tasks:    3 successful, 3 total
[exit=0]
################ $ pnpm exec turbo run build --force
@driftguard/core:build: $ tsc -p tsconfig.build.json
 Tasks:    2 successful, 2 total
[exit=0]
################ $ pnpm exec turbo run test:unit --force
@driftguard/core:build: $ tsc -p tsconfig.build.json
@driftguard/core:test:unit:  Test Files  5 passed (5)
@driftguard/core:test:unit:       Tests  58 passed (58)
@driftguard/db:test:unit:  Test Files  5 passed (5)
@driftguard/db:test:unit:       Tests  69 passed (69)
 Tasks:    3 successful, 3 total
[exit=0]
```

core:build is printed before db:lint in the lint run (full log order: core:build, core:lint, db:lint).
