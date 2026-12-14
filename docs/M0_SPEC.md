# Milestone 0 — Repo Skeleton Spec (DRAFT, awaiting approval)

Status: **planning only**. Nothing in this file has been installed or run yet. Version numbers marked _(verify)_ must be checked at install time and the resolved versions recorded in `pnpm-lock.yaml`; do not trust the numbers here over the lockfile.

## 0. Scope

**In M0:** workspace + build orchestration, strict TypeScript, lint/format, a unit-test runner, local Postgres + Redis via Docker Compose, a CI workflow, `.gitignore`, `.env.example`, and filled-in `Commands` in `CLAUDE.md`.

**Not in M0 (deliberately):** Next.js app, Express server, Drizzle schema, BullMQ, auth, and any DB/Redis integration tests. Those belong to M1–M6. M0 proves that the pipeline (install → lint → typecheck → test → CI) works and that a failing check really fails.

The gate is: CI green on an empty app, and the competitor matrix reviewed.

## 1. Repo layout

```
.
├── .github/workflows/ci.yml
├── apps/                      # created empty in M0 (with .gitkeep); filled in later
│   ├── api/                   # M1+  Express REST API
│   ├── worker/                # M3+  BullMQ workers
│   └── web/                   # M6+  Next.js dashboard
├── packages/
│   ├── tsconfig/              # @driftguard/tsconfig : shared base configs (no code)
│   ├── eslint-config/         # @driftguard/eslint-config : shared flat config
│   └── core/                  # @driftguard/core : M0 has one pure function + one test (pipeline canary)
├── docs/
│   ├── adr/                   # 0001-*.md onward
│   ├── results/               # command outputs backing any published number
│   ├── competitor-matrix.md
│   └── M0_SPEC.md
├── docker-compose.yml
├── .env.example
├── .gitignore
├── .nvmrc
├── .prettierrc.json / .prettierignore
├── eslint.config.mjs          # re-exports @driftguard/eslint-config
├── package.json               # root scripts only, private: true
├── pnpm-workspace.yaml        # packages: ["apps/*", "packages/*"]
├── turbo.json
├── tsconfig.json              # solution-style root (references only) for editor support
├── CLAUDE.md
└── PROJECT_PLAN.md
```

Why `packages/core` exists in M0: CI needs at least one real lint, typecheck and test target to prove the pipeline, or "CI green" means nothing. The alternative of empty `apps/*` packages with `echo` scripts was rejected because it hides misconfiguration until M1.

Package scope `@driftguard/*` is cheap to rename now, but the name-collision check (Plan §8.1) is still open.

## 2. Tooling

### 2.1 Runtime and package manager

- Node: current Active LTS line _(verify, expected 24.x)_, pinned in `.nvmrc` and `engines.node`.
- pnpm: pinned through the root `packageManager` field (`pnpm@<x.y.z>`) and enabled with Corepack, so CI and local runs use the same version.
- `pnpm-workspace.yaml`: `packages: ["apps/*", "packages/*"]`.

### 2.2 Turborepo (`turbo.json`)

| Task        | dependsOn | outputs       | cache |
| ----------- | --------- | ------------- | ----- |
| `build`     | `^build`  | `dist/**`     | yes   |
| `typecheck` | `^build`  | —             | yes   |
| `lint`      | —         | —             | yes   |
| `test`      | `^build`  | `coverage/**` | yes   |

Root scripts: `"lint": "turbo run lint"`, `"typecheck": "turbo run typecheck"`, `"test": "turbo run test"`, `"build": "turbo run build"`, `"format": "prettier --write ."`, `"format:check": "prettier --check ."`.

Trade-off: Turbo's cache can hide a flaky test, because a cached run doesn't execute it. CI does not persist `.turbo` between runs and no remote cache is configured in M0, so every CI run executes every task. We can revisit this once the suite is slow.

### 2.3 TypeScript (`packages/tsconfig/base.json`)

- `strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`, `noFallthroughCasesInSwitch: true`, `useUnknownInCatchVariables` (implied by strict), `verbatimModuleSyntax: true`, `isolatedModules: true`, `skipLibCheck: true`, `target: ES2023`.
- `node.json` extends base: `module`/`moduleResolution: NodeNext`, ESM (`"type": "module"` in every package).
- `exactOptionalPropertyTypes`: **off** (proposed). It catches real bugs, but it often fights generated types from ORMs and validation libraries. Revisit in M1 once we see Drizzle and Zod together; record the decision in an ADR.
- `typecheck` script per package: `tsc --noEmit`.

### 2.4 ESLint (flat config, `packages/eslint-config`)

- `@eslint/js` recommended + `typescript-eslint` `strictTypeChecked` + `stylisticTypeChecked`, using `parserOptions.projectService: true`.
- Rules turned on explicitly: `@typescript-eslint/no-floating-promises`, `no-misused-promises`, `switch-exhaustiveness-check`, `no-console: error` (Pino comes later; until then, nothing logs).
- `eslint-config-prettier` last, so ESLint makes no formatting decisions.
- `--max-warnings 0` in every `lint` script.

### 2.5 Prettier

- `.prettierrc.json`: defaults plus `"singleQuote": true`, `"trailingComma": "all"`, `"printWidth": 100`.
- `.prettierignore`: `pnpm-lock.yaml`, `dist`, `coverage`, `.turbo`, `docs/results`.
- Formatting is checked in CI with `format:check`. There is no pre-commit hook in M0, to keep the toolchain small; adding `lefthook` is a possible later ADR.

### 2.6 Vitest

- One `vitest.config.ts` per package, run through Turbo (`"test": "vitest run"`) so results are cached and parallel per package. The rejected alternative is a single root `projects` config: it is simpler, but you lose per-package caching.
- `packages/core` M0 canary: a pure function such as `assertNever` or a tiny `Result` type, with tests that include one negative case.
- Coverage (`@vitest/coverage-v8`) is configured but not gated in M0 (there is no meaningful code yet).
- Testcontainers is **not** added until M1.

## 3. Docker Compose (local dev only)

```yaml
# docker-compose.yml (proposed)
name: driftguard
services:
  postgres:
    image: postgres:17-alpine # (verify) pin major; digest pinning optional
    environment:
      POSTGRES_USER: ${POSTGRES_USER:?set in .env}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?set in .env}
      POSTGRES_DB: ${POSTGRES_DB:?set in .env}
    ports: ['127.0.0.1:${POSTGRES_PORT:-5432}:5432']
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U $${POSTGRES_USER} -d $${POSTGRES_DB}']
      interval: 5s
      timeout: 3s
      retries: 10
  redis:
    image: redis:7-alpine # (verify) see licence note below
    command: ['redis-server', '--appendonly', 'yes']
    ports: ['127.0.0.1:${REDIS_PORT:-6379}:6379']
    volumes: [redisdata:/data]
    healthcheck:
      test: ['CMD', 'redis-cli', 'ping']
      interval: 5s
      timeout: 3s
      retries: 10
volumes:
  pgdata:
  redisdata:
```

Design notes:

- Ports are bound to `127.0.0.1`, so the databases are never exposed on the LAN, which matters on shared university networks.
- `:?` makes Compose fail loudly if `.env` is missing. Nothing has a default password.
- Health checks let `docker compose up --wait` block until both services are ready.
- Redis licence: Redis changed its licence terms in 2024–2025. For local development this doesn't matter. If we ever redistribute an image, check the current licence on redis.io, or swap in Valkey (a BSD-licensed fork that is protocol-compatible). _(Unverified detail; check before deciding.)_
- BullMQ needs `maxmemory-policy noeviction`. Add it in M3 together with the code that depends on it, not now.

## 4. GitHub Actions (`.github/workflows/ci.yml`)

```yaml
name: ci
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true
jobs:
  checks:
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4 # (verify latest major)
      - uses: pnpm/action-setup@v4 # reads packageManager field
      - uses: actions/setup-node@v4
        with:
          node-version-file: .nvmrc
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm format:check
      - run: pnpm lint
      - run: pnpm typecheck
      - run: pnpm test
  compose-config:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
      - run: cp .env.example .env && docker compose config --quiet
```

Notes:

- `permissions: contents: read` gives least privilege. PR-comment permissions are added in M7, scoped to that job only.
- CI has no secrets in M0 and never will have LLM keys (`CLAUDE.md`: "CI never hits a live LLM").
- The `compose-config` job only validates that the YAML and env interpolation work. It doesn't start containers, which keeps CI fast. Real DB tests come in M1 via Testcontainers.
- Pinning actions by SHA is more secure against supply-chain attacks but adds Dependabot churn. M0 pins by major version. Moving to SHA pins (with Dependabot) is a candidate ADR.

## 5. `.gitignore`

```
node_modules/
dist/
coverage/
.turbo/
.next/
*.tsbuildinfo
.env
.env.*
!.env.example
*.log
.DS_Store
# local recordings that may contain real LLM outputs (M3+): keep out until reviewed
.recordings-local/
```

## 6. `.env.example` (placeholders only)

```
# Copy to .env and change values. Never commit .env.
NODE_ENV=development
LOG_LEVEL=info

POSTGRES_USER=driftguard
POSTGRES_PASSWORD=change-me-local-only
POSTGRES_DB=driftguard
POSTGRES_PORT=5432
DATABASE_URL=postgres://driftguard:change-me-local-only@127.0.0.1:5432/driftguard

REDIS_PORT=6379
REDIS_URL=redis://127.0.0.1:6379
```

No LLM provider keys yet. They are added in M3 together with the provider abstraction and Zod-validated env parsing.

## 7. ADRs to write during M0

- `0001-monorepo-tooling.md`: pnpm + Turbo, per-package Vitest via Turbo, no remote cache.
- `0002-typescript-strictness.md`: the flag set above and why `exactOptionalPropertyTypes` is deferred.

## 8. Verify commands (what you will run)

```bash
# 0. Toolchain
node -v                                  # matches .nvmrc
corepack enable && pnpm -v               # matches packageManager

# 1. Install reproducibly
pnpm install --frozen-lockfile

# 2. The four gates
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test

# 3. Gates actually bite (each must FAIL, then revert)
echo 'export const x: number = "nope";' > packages/core/src/_probe.ts && pnpm typecheck; rm packages/core/src/_probe.ts
printf 'export {};\nvoid 0;\nPromise.resolve(1);\n' > packages/core/src/_probe.ts && pnpm lint; rm packages/core/src/_probe.ts

# 4. Turbo caching works (second run should report full cache hits)
pnpm test && pnpm test

# 5. Local services
cp .env.example .env                     # then edit the password locally
docker compose config --quiet
docker compose up -d --wait
docker compose ps                        # both services "healthy"
docker compose exec postgres sh -c 'pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
docker compose exec redis redis-cli ping # expect PONG
docker compose down                      # add -v to also drop volumes

# 6. Hygiene
git check-ignore .env                    # must print ".env"
git status --short                       # no .env, node_modules, dist, .turbo listed

# 7. CI
# Push a branch and open a PR; both jobs "checks" and "compose-config" must be green.
```

At the end of M0 these commands are copied into the `## Commands` section of `CLAUDE.md`.

## 9. Open questions before executing M0

1. Should `apps/*` be created empty (`.gitkeep`) now, or only when each milestone needs them? My proposal is empty now, so the layout is visible from the start.
2. Is a pre-commit hook wanted, or is CI enough for now? My proposal is CI only.
3. Postgres major version: is there a deployment target in M9 that constrains it?
