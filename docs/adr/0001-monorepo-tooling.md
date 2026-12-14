# ADR 0001: Monorepo tooling

Status: accepted (M0)

## Decision

- **pnpm workspaces + Turborepo.** Workspace globs are `apps/*` and `packages/*`. pnpm is pinned through the root `packageManager` field, so CI (`pnpm/action-setup`) and local runs use the same version.
- **Per-package Vitest, run through Turbo** (`"test": "vitest run"`), so results are cached and parallel per package.
- **No Turbo remote cache, and CI does not persist `.turbo`.** Every CI run executes every task.
- **Shared dev-tool versions live in the pnpm `catalog:`** in `pnpm-workspace.yaml`. Packages reference `catalog:` instead of repeating ranges, so versions cannot drift between packages. Resolved versions are in `pnpm-lock.yaml`.
- **Node:** `.nvmrc` = `26`, `engines.node` = `>=26.0.0`. Per the official Node release schedule (`nodejs/Release` `schedule.json`, checked 2026-12-14), v26 entered Active LTS on 2026-10-28 and v24 moved to Maintenance on 2026-10-20. M0_SPEC expected 24.x; the schedule says 26 is the current Active LTS, so 26 is used.

## Rejected alternatives

- **Single root Vitest `projects` config.** Simpler, but loses per-package Turbo caching.
- **Empty `apps/*` packages with `echo` scripts as the CI canary.** They hide misconfiguration until M1. `packages/core` provides one real lint, typecheck, build and test target instead.

## Trade-offs

- Turbo's cache can hide a flaky test, because a cached run does not execute it. Mitigated by having no persisted or remote cache in CI. Revisit when the suite is slow.
- pnpm 12 enforces a `minimumReleaseAge` supply-chain guard (24 h by default; the install failed on a package published within that window). Prettier is therefore pinned exactly to 3.10.2, the newest version older than the window on 2026-12-14, instead of excluding it from the guard. Bump it deliberately once a newer release has aged.
- No pre-commit hook in M0 (CI only). `lefthook` is a possible later ADR. Third-party GitHub Actions are pinned to full commit SHAs (version in a trailing comment) because tags are mutable; the SHAs were resolved with `git ls-remote` and each matches an exact release tag. They need manual bumps until a later ADR adds Dependabot.
