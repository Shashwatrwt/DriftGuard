# M2 spec amendment pass: notes

Branch `docs/m2-spec-amendments`, uncommitted. Docs only: `docs/M2_SPEC.md` (edited) and this file (new). No code, ADR, `CLAUDE.md` or `PROJECT_PLAN.md` change. Section numbers of the spec are unchanged; the only new section is §12 (Amendment log). Every number below comes from a command run in this pass (section 7) or from a cited file.

## 1. Owner decisions (answered 2026-12-28)

| Id | Question | Answer | Where written |
| --- | --- | --- | --- |
| D1 | Parser versus CSRF guard order | Document current behaviour: parser first; a cross-site request with a body the parser refuses gets 400, 413 or 415; nothing is written or charged; the order may move later | §4.1, paragraph "A5" |
| D2 | Trusted `Origin` with `Sec-Fetch-Site: cross-site` | A trusted `Origin` is sufficient; revisit if web and API deploy on the same site | §5.2 layer 2 |
| D3 | Token requests and the cookie CSRF guard | Both: forward note (designed in M7) and open question OQ13, with the constraint "a request carrying both a cookie and a token must not skip the guard while authenticating by cookie" | §5.2 layer 4, §10.2 OQ13 |

Three further instructions from the owner after the plan was approved: (1) A13 must not renumber §4.1 steps (see section 3); (2) C1–C9 are fixed in this pass, each tagged "(amendment C#)"; (3) the OQ13 constraint above. A7 and C2 both change the §4.1 step 3 field list and are one edit tagged "(amendment A7, C2)".

## 2. Amendments: source, target, status

A-ids are those of the slice notes (unrelated to the `db:audit` rule A1 of §7). "Written" means the text is in the spec, tagged with its id.

| Id | Source | Target in the spec | Status |
| --- | --- | --- | --- |
| A1 | `m2b2-b-1-probes.md` ("A1"), ADR 0017 item 3 | §4.3 row and footnote | written |
| A2 | `m2b2-b-1-probes.md` ("A2", P-B2 table), ADR 0017 item 8 | §4.1 closing paragraph, T12, N12 | written |
| A3 | no results file holds its wording; recoverable text is ADR 0017 item 12 (owner decision 2026-12-22) and the M2b-2a memory note | §7, new paragraph | written, text only from ADR 0017 item 12 (no `details` schema or emitter is stated because no source gives one) |
| A4 | `m2b2-b-2-probes.md`, `session-read-only-notes.txt` (sections 3 and 4), ADR 0017 item 19 | I5, §4.1 step 1, §5.1 session row | written: I5 holds on live sessions; exceptions are Better Auth `get-session` (slides), `verify-email`, and an already-expired cookie (deletes its dead row) |
| A5 | `m2b2-b-3b-notes.md` (section 6); the "waits for P-B4" line is in `m2b2-b-1-probes.md`, and P-B4 ran in 3b | §4.1, new paragraph | written, with D1 |
| A6 | `m2b2-b-1-probes.md`, `m2b2-b-3a-notes.md` (extension), `m2b2-b-3b-notes.md` (3b part), ADR 0017 | §9 intro and table, §4.3 and §8 slice cells | written (status in the Slice cell; M2b-2 row replaced by five rows) |
| A7 | `m2b2-b-1-probes.md`, ADR 0017 items 6, 9, 10 | §4.1 step 3, N10 (c), N11 | written (step 3 shared with C2) |
| A8 | `m2b2-b-3a-notes.md` (section 5, A8 written out there) | new paragraph after the §8 table, tags in N01, N03, N17 | written |
| A9 | `m2b2-b-3a-notes.md` | §5.3 row `POST /api/orgs` | written |
| A10 | `m2b2-b-3a-notes.md` | §4.1, "Self routes" paragraph | written |
| A11 | `m2b2-b-3a-notes.md` | N08 | written |
| A12 | `m2b2-b-3a-notes.md` | N16 | written |
| A13 | `m2b2-b-3b-notes.md` (sections 5.1 and 6) | §4.1 steps 1 and 2 and the evaluation-order sentence, §5.2 layer 2, N13 | written without renumbering (section 3) |
| A14 | `m2b2-b-3b-notes.md` | N19 | written |
| A15 | `m2b2-b-3b-notes.md` | §4.1 step 5 | written |
| Status | this brief | header line 3; §9 | written |
| U7 row | this brief | §0 table | written (`now()` half closed in M2b-1, lock half open for M2c; the section 0 amendment paragraph already said so) |
| N26 | this brief ("the §9 N26 cell") | §9 M2a-3 Tests cell | written: N26 added (ADR 0015's M2a-3 update records N26) |
| "gainsthis" | this brief | – | **skipped: not present.** `grep` for the word over `docs/` finds nothing and `git log -S` over `docs/M2_SPEC.md` is empty. It was reported on line 304 of the 2026-12-20 version, where the text reads "N13 gains this case" (now in §5.2's amendment paragraph); the typo was never committed as written |

## 3. A13 and the step numbers: citation check

The owner asked to keep the step numbers if any citation names step 1 or 2. Grep of `apps`, `packages` (src and test), `docs/adr`, `docs/results`, `docs/M1_SPEC.md`, `docs/STATS_SPEC.md` and `CLAUDE.md` for a numbered-step citation, then a narrower grep for "§4.1" and spec-step phrases. Citations of §4.1 steps:

| Step | Cited by |
| --- | --- |
| 1 (authenticate) | `packages/auth/src/create-auth.ts` line 21; `packages/core/src/principal.ts` line 4 |
| 3 (route declaration) | `apps/api/test/unit/define-route.test.ts` line 16 |
| 4 (org scope) | `packages/db/src/tenant/with-member.ts`, `packages/db/src/errors.ts`, `packages/db/src/database.ts`, `packages/db/src/repo/types.ts`, `packages/db/test/integration/with-member.test.ts` |
| 5 (validate) | `apps/api/test/unit/route-pipeline.test.ts` line 230; ADR 0017 item 7 |

Other mentions of "§4.1" without a step number (`apps/api/eslint.config.mjs`, `src/http/errors.ts`, `src/http/define-route.ts`, `test/unit/n12-lint.test.ts`, ADR 0017 header and item 9) are unaffected. No citation names step 2. Because step 1 is cited, **nothing was renumbered**: step 2 (the CSRF guard) is stated as evaluated before step 1, with the evaluation order 2, 1, 3, 4, 5, 6 written out above the list. The other grep hits (`docs/results/*-verify*.txt` run logs, ADR 0004, `STATS_SPEC.md`, `bootstrap-lock.ts`) use "step" in unrelated senses and were not read for spec citations beyond the file-name match.

## 4. Consistency sweep

Statements in the spec that contradicted the merged code or ADRs 0014–0019. ADR 0014 (statistics engine) does not mention M2 and has no contradiction with this spec. ADR 0019 cites "milestone table reserves 0017 and 0018": still true in §9 (M2c row keeps "0018 only if the advisory-lock fallback is used").

**Covered by an amendment**

| Contradiction | Amendment |
| --- | --- |
| §4.1 lists authenticate before the CSRF guard; code, ADR 0017 item 9 and N10 run the guard first | A13 |
| §4.1 step 3, N10, N11 allow `public` scope; none exists | A7 |
| §4.1, T12, N12 name `no-restricted-imports`; the gate is selectors, narrowed type and runtime object | A2 |
| I5 "no route of ours is exempt" and §5.1 "expiry slides on use" | A4 |
| `me:read` missing from the matrix | A1 |
| §5.3 "Express-level memory limiter"; `X-Retry-After` for orgs | A9 |
| N08, N13, N16, N19 wording | A11, A13, A12, A14 |
| §9 M2b-2 row (project routes, N07, E1 not delivered there) | A6 |
| Header "Nothing here has been installed, generated or run" | Status |
| U7 row; N26 missing from §9 | nits |

**Found by the sweep and corrected in this pass (C1–C9)**, each tagged "(amendment C#)" in the spec. For each, the source sentence:

- **C1** (§0 table: U1–U6 and U8 still listed as unconfirmed). Sources: ADR 0015, M2a-2 update: "**U1 (UUIDv7):** confirmed for `auth_users`, `auth_accounts` and `auth_sessions` (id and user_id)" and "**U8 (grants):** migration 0007 narrows UPDATE to column level"; ADR 0015, M2a-3 update: "Database hooks fire on success paths only, so login events come from the Express wrapper. Custom rate-limit rules replace the built-in ones (5 per 600 s observed for sign-up and send-verification-email)" (U3, U5) and "Sign-in failures are uniform (401) except" one recorded case (U2); `m2b2-b-1-probes.md`, heading "U6 (P-B1): shape of Express 5.3.0's router stack"; spec §5.1, "U4 (2026-12-20): the configured instance exposes 32 (method, path) pairs, 26 outside the list". The lock half of U7 stays open.
- **C2** (§4.1 step 3 field list). ADR 0017 item 6: "A declaration is `{ method, path, scope: 'self' | 'org', action, body?, audit?, params?, run }`. There is **no `public` scope**"; item 21: "`requireVerifiedEmail` is a declaration flag"; item 22: "declared on the route as `rateLimit: { max: 5, windowMs: 3 600 000 }`". Checked against `RouteDef` input types in `apps/api/src/http/define-route.ts`: `params` is on org routes only, `requireVerifiedEmail` and `rateLimit` on self routes only.
- **C3** (§4.1 step 4 callback context). ADR 0017 item 1: "`fn` receives `(repos, { role, actor, userId })`".
- **C4** (§5.2 layer 1 and its 2026-12-20 amendment said the origin check runs only with a `Cookie`). `m2a3-probes.md`: "§5.2 says layer 1 "runs only when the request carries a `Cookie` header". **That is not what 1.7.31 does.** Without a cookie it still refuses cross-site sign-in and sign-up when Origin, Referer or Sec-Fetch-* is present." and "It does **not** check sign-out or send-verification-email without a cookie, and it checks nothing on a header-less request."; also "Better Auth sets `skipOriginCheck` to true when `NODE_ENV=test`" with the fix `advanced.disableOriginCheck: false` (ADR 0015, M2a-3 update).
- **C5** (§5.2 "Open for M2a-3": does the client send JSON on sign-out and send-verification-email). `m2a3-probes.md`: "Requiring `application/json` on every non-safe request does not break the stock client, including the empty-body POST."
- **C6** (§5.3 "U5 (M2a-3) measures the behaviour"). ADR 0015, M2a-3 update: "Custom rate-limit rules replace the built-in ones (5 per 600 s observed for sign-up and send-verification-email)."
- **C7** (§7 "U3 decides hook versus Express-wrapper emission"). ADR 0015, M2a-3 update: "Database hooks fire on success paths only, so login events come from the Express wrapper."
- **C8** (§10.2 OQ12 "open"). ADR 0015, M2a-2 update: "The DB constraint `auth_users_email_unique` is case-sensitive; a `lower(email)` unique index is not added (owner decision)." and "Better Auth lower-cases emails on sign-up and sign-in, so the application path is safe." OQ12 is now closed.
- **C9** (formatting). The §9 paragraph of the M2b-1 amendment ran into the "Common gate" line with no blank line; one blank line added. No source needed.

**Not found:** no contradiction in invariants I1–I4, the layer order of §5.2 (apart from the cookie claim in C4), error codes beyond those covered, or status values, other than those above. This is a sweep by reading and grep, not a proof of absence.

## 5. Left as written on purpose (stale-but-historic, not contradictions)

- §0's dated amendment paragraphs and the "Amendment 2026-12-2x" paragraphs record what was true when written; they were not rewritten. Where one is now wrong, a newer tagged amendment follows it (for example the §5.2 amendment of 2026-12-20, which was edited in place and tagged C4 and C5 because its claim was measured wrong).
- §3.2 was not touched: `packages/db/test/unit/privilege-snapshot-vs-spec.test.ts` parses the text between `### 3.2 ` and `### 3.3 `.
- The M2b-1 amendment in §9 still says "The permission matrix and `can()` stay in M2b-2"; that is true (they landed in M2b-2a).

## 6. Not established

- A3 has no wording in any results file; the text is a restatement of ADR 0017 item 12, nothing more.
- The delivered-by PR numbers come from `git log --merges` on `main` (merge commits #11–#14, #18, #20–#22, #24, #25); the mapping of a slice to a PR is by branch name and was not checked against the PR bodies.
- C4's measurements are quoted from `m2a3-probes.md` and ADR 0015; they were not re-run in this pass (docs only).
- The check that no spec text contradicts code is by reading the cited ADRs and `RouteDef`; the rest of `apps/api/src` was not re-read.

## 7. Verification (commands run in this pass)

- `pnpm format:check`: exit 1; only `PROJECT_PLAN.md` is reported (known, protected file). `docs/M2_SPEC.md` passes after `prettier --write` on that one file. `docs/results` is in `.prettierignore`, so this notes file is not format-checked.
- `pnpm --filter @driftguard/db test:unit`: 9 files, 192 tests passed (this suite parses the spec's §3.2).
- Headings: 32 before, 33 after; the lists are identical except the added `## 12. Amendment log`.
- Hunks: `git diff -U0` shows no hunk inside §3.2 (lines 136–158). The hunk in lines 94–111 is the threat table re-aligned by Prettier after the T12 edit.
- Pattern check for local paths, the owner's name, connection strings and credentials, over the spec: 21 matching lines now and 21 at HEAD, all of them the word for a credential used as a design concept or the name of an env placeholder; no path, name or connection string. One of them (the U2 row) is an existing line that this pass extended. The same check over this notes file finds nothing.
- `git status --short`: see the final report; it must list only `docs/M2_SPEC.md` and this file.
