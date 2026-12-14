# ADR 0002: TypeScript strictness and version

Status: accepted (M0)

## Decision

`packages/tsconfig/base.json` enables: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`, `skipLibCheck`, `target: ES2023`. `node.json` adds `module`/`moduleResolution: NodeNext` (ESM; every package has `"type": "module"`), `lib: ["ES2023"]` (no DOM types in server packages) and `types: ["node"]`.

`useUnknownInCatchVariables` is implied by `strict`.

## `exactOptionalPropertyTypes` is deferred

It catches real bugs but often fights generated types from ORMs and validation libraries. Revisit in M1 once Drizzle and Zod are in the same codebase, then record the outcome here.

## TypeScript is held at 6.x

At M0 install time the newest TypeScript on npm was 7.x, but `typescript-eslint`'s peer range is `>=4.8.4 <6.1.0` (read with `npm view typescript-eslint peerDependencies`). Type-aware linting is a hard requirement, so `typescript` is pinned to `~6.0.3` in the catalog. Revisit when `typescript-eslint` widens its range.

## ESLint

Flat config, `strictTypeChecked` + `stylisticTypeChecked` with `projectService`, `eslint-config-prettier` last, `--max-warnings 0`. `no-console` is an error until Pino arrives. `consistent-type-definitions` (from the stylistic preset) means object shapes are declared with `interface`.
