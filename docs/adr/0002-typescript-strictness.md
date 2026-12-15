# ADR 0002: TypeScript strictness and version

Status: accepted (M0)

## Decision

`packages/tsconfig/base.json` enables: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `isolatedModules`, `skipLibCheck`, `target: ES2023`. `node.json` adds `module`/`moduleResolution: NodeNext` (ESM; every package has `"type": "module"`), `lib: ["ES2023"]` (no DOM types in server packages) and `types: ["node"]`.

`useUnknownInCatchVariables` is implied by `strict`.

## `exactOptionalPropertyTypes` is enabled (decided in M1b-1)

It was deferred at M0 because it often fights generated types from ORMs and validation libraries. M1b-1
time-boxed the trial against the real code (Drizzle 0.45 + Zod 4): turning it on produced **one** error in
`packages/db` and none in `packages/core`. Zod writes optional fields as `x?: T | undefined`, which the
hand-written input interfaces (`x?: T`) rejected. Fix: optional properties of repository input types are
declared `x?: T | undefined`, meaning "may be omitted or passed as undefined"; nothing else changed. It is now
in `packages/tsconfig/base.json` for every package. The benefit is that `{ x: undefined }` and an omitted `x`
are no longer silently the same type, which matters where an omitted key changes a hash or an UPDATE.

## TypeScript is held at 6.x

At M0 install time the newest TypeScript on npm was 7.x, but `typescript-eslint`'s peer range is `>=4.8.4 <6.1.0` (read with `npm view typescript-eslint peerDependencies`). Type-aware linting is a hard requirement, so `typescript` is pinned to `~6.0.3` in the catalog. Revisit when `typescript-eslint` widens its range.

## ESLint

Flat config, `strictTypeChecked` + `stylisticTypeChecked` with `projectService`, `eslint-config-prettier` last, `--max-warnings 0`. `no-console` is an error until Pino arrives. `consistent-type-definitions` (from the stylistic preset) means object shapes are declared with `interface`.
