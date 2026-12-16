# ADR 0012: NUL and lone surrogates are rejected at the boundary

Status: accepted (M1b-2a chunk a). Spec: `docs/M1_SPEC.md` §2.6, §8.3 "Untrusted data" (amended in r6).

## Context

The spec said hostile strings, "NUL characters" included, must "round-trip as data". Probed against
PostgreSQL 17 (`docs/results/m1b2a-probes.txt`):

| Value          | `text`                                  | `jsonb`     |
| -------------- | --------------------------------------- | ----------- |
| NUL            | 22021 error                             | 22P05 error |
| lone surrogate | **accepted, silently stored as U+FFFD** | 22P02 error |

A NUL cannot round-trip at all. The lone surrogate is worse in `text`: the stored value differs from the value
that was hashed (a tag, for instance), so `content_hash` would no longer describe the stored row and `db:audit`
rule P4 would report a tampering that nobody did.

## Decision

`isCleanText` / `cleanText` in `packages/core`: a string is clean when it has no NUL and no lone surrogate. Every
string that can reach the database is validated with it at the Zod boundary: all JSON strings **and object keys**
(`boundedJsonSchema`), tags, check specs, agent config, and every text input of the repositories. A violation is
a `ValidationError` naming the field path, never the value. Valid surrogate pairs (astral characters) and U+FFFD
itself are accepted.

The JSON shape check (`boundedJsonSchema`) is now **iterative** and stops at the first violation: depth, text and
value count are checked before anything recursive (`canonicalJson`, the database) sees the value. Previously a
100,000-deep value inside an agent config reached `canonicalJson` and threw `RangeError`.

## Consequences

Spec §8.3's "round-trip as data" holds for everything except NUL and lone surrogates, which are rejected with a
typed error instead. Binary data must be encoded (base64) by the caller.
