# M2b-2b-1 sabotage checks

Procedure (as in M2b-1 and M2b-2a): copy the file to a scratchpad backup, apply **one** change, run the named test file(s), record failed/passed,
restore with `cp`, compare byte for byte, then `git status --short` shows only the intended files. Raw log: `m2b2-b-1-sabotage-run.txt`.
Counts are `failed / passed` of the named file; each file also has positive controls, so a sabotage that broke everything would show it.

| # | Sabotage | Test file | Result |
| --- | --- | --- | --- |
| S1 | a missing principal becomes a placeholder user | route-pipeline; N11 | 4 / 15 of 19; N11 2 / 3 of 5 (no-cookie and forged-cookie loops) |
| S2 | org id read from `x-org-id` when present | route-pipeline | 1 / 18 ("header and query ignored") |
| S3 | `ForbiddenError` caught, handler runs anyway | route-pipeline | 2 / 17 |
| S4 | body parsed before `withMember` | route-pipeline | 3 / 16 (including "denied + invalid body is 403") |
| S5 | GET-must-be-`:read` rule removed (I5) | define-route | 1 / 43 |
| S6 | audit rule skipped for self scope | define-route | 1 / 43 (amendment 4, "no exceptions") |
| S7 | strict-body check removed | define-route | 5 / 39 |
| S8 | enumerator treats untagged layers as infra | n10 | 3 / 14 (the three (c) canaries) |
| S9a | enumerator stops reporting untagged routes | n10 | 3 / 14 (raw `app.get`, same-path raw route, seam route) |
| S9b | enumerator stops comparing live routes with `ROUTES` | n10 | 1 / 16 |
| S10 | N12 mount and `withTenant` selectors removed | n12-lint; `_probe.ts` | 20 / 9 of 29; probe lint 1 message (only the base `import('pg')`) |
| S11 | N12 block written without the base selectors (flat-config trap) | n12-lint; `_probe.ts` | 3 / 26; probe lint 3 messages (the `import('pg')` line no longer reported) |
| S12 | compose passes the full `Database` | n10 | 1 / 16 (keys of `services.db`) |
| S13a | `NotFoundError` mapped to 403 | route-pipeline | 1 / 18 |
| S13b | `ForbiddenError` mapped to 404 | route-pipeline | 2 / 17 |
| S14 | CSRF guard removed from the `/api/auth/*` chain (owner addition 1) | n10; **N13 (unchanged M2a-3)** | n10 3 / 14; N13 7 / 5 of 12 |

S14's N13 count matches the M2a-3 sabotage 4 (7 of 12), so that suite bites exactly as it did.

## Reporting notes

- The first N11 run under S1 produced no parsable summary and its raw output was not kept; the cause is unknown. S1 was run again and parsed (the second S1 block in the log). Nothing is claimed from the unparsed run.
- **Tested but not sabotaged:** "the response is written only after `withMember` returns" (gated fake database); `infra()` re-tagging; probe P-B6.
- S10 shows the probe file still gets one lint message: the base boundary rule for `import('pg')`, which is why that line is in the probe.
- The red run is in `m2b2-b-1-red.txt`; it found one vacuous test (see `m2b2-b-1-probes.md`, finding 1), which was fixed before any green claim.
