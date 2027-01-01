# ADR 0020: provider abstraction, canonical request hash, and record/replay in `@driftguard/providers`

Status: proposed (M3b-1). Numbered 0020 because 0018 is cited as "not needed" in `docs/M2_SPEC.md` (A31) and 0019 is
taken. Evidence: `docs/results/m3b1-*` (predictions and observed values in `m3b1-predictions.md`; hand-offs in
`m3b1-notes.md`). Touches no database, no network, no queue, no AI SDK and no route.

## Context

PROJECT_PLAN section 4.2.3 requires that platform tests never hit a live LLM and that a completed baseline can be
reused. The M3 gate is "replay run is byte-identical; cache miss fails loudly in CI". `docs/M1_SPEC.md` section 11 adds
that the recording key must include the repeat index, so that replay keeps the recorded sample distribution instead of
collapsing to one sample per case. Later slices plug into this one: M3b-2 (live AI-SDK adapter), M3c (runner), M3d
(retries and DLQ), M4 (judge), M5 (baseline reuse).

## Decisions

1. **New package `packages/providers`** (`@driftguard/providers`), depending on `@driftguard/core` and `zod` only.
   `pino` is a devDependency at the pin `apps/api` uses, imported only from tests. The package never imports `db`,
   `auth` or `stats`. Its lint config bans `fetch`, sockets, HTTP clients, `child_process`, the AI SDK, the DB drivers,
   `Date`, `performance`, `process` and `Math.random` in shipped source, so a test cannot reach a live LLM by accident.
   The real clock lives in one file, `src/clock.ts`; everything else receives a `Clock`.
2. **Two interfaces, on purpose.** `ProviderAdapter` (`id`, `complete(request, ctx) -> ProviderResponse`) is what the
   fake and the future live adapter implement: it returns a bare response. `Provider` (`complete(unknown, ctx) ->
{ response, meta }`) is what the mode wrappers return to callers. The split means an adapter can never put latency,
   timestamps or origin inside its response, so the compared bytes cannot contain them, and the wrappers are the single
   place that validates, times and labels a call. Rejected: one interface with `meta` returned by adapters (every
   adapter would have to get timing and origin right, and a replayed call would need a fake `meta`).
3. **The request key.** `requestHash(request) = 'v1-' + sha256(canonicalJson({ request, scheme, v: 1 }))`. The WHOLE
   parsed request is hashed generically, so a field the schema accepts cannot be forgotten by the key. Object key order
   does not matter; array order does. Absent is not an explicit default (we do not know or track provider defaults).
   There is no Unicode normalisation: we hash what we send. **Excluded, by construction (the types have no field for
   them):** org, recording id, sample index (separate store-key parts), credentials, headers, base URL, timeouts,
   signals, trace and request ids, timestamps, run/attempt/case ids. The version appears inside the hashed document and
   as the prefix; adding a new optional field does not change existing keys, and after a bump an old recording is a
   loud miss, never a misread.
4. **A `__proto__` key in free JSON is hashed and stored, not dropped.** Tool arguments, tool results and schemas are
   free JSON. Copying keys with `out[key] = value` would turn an own `__proto__` key into a prototype assignment and
   silently drop it, so two different requests would share a key. We rebuild objects with `Object.fromEntries`, which
   defines own properties. Tests: H7 (hash), SC14a-c (store round trip), M16a/b (modes); `Object.prototype` is checked
   for pollution in each.
5. **Recording sets, bound to an org.** Store key: org, then `recordingId`, then (`requestHash`, `sampleIndex`). A
   recording set is written by exactly one run (M3c: `recordingId` = the recording run's id), so topping up an old set
   with samples drawn months later cannot mix model snapshots. `RecordingStore.forOrg(orgId)` returns a store bound to
   that org whose methods take no org argument, the same shape as `withTenant` (ADR 0003): once bound, code cannot name
   another org. Rejected: an org-wide pool (no snapshot integrity), an `orgId` argument on every call (one forgotten
   argument is a leak), and `orgId` inside the request hash (isolation would depend on every call site hashing
   correctly, and golden hashes would become org-dependent).
6. **Three modes and no fourth.** `live` calls the adapter. `record` returns the existing entry if there is one (so an
   at-least-once re-execution gets the recorded bytes), otherwise calls the adapter and stores a SUCCESS; an error
   propagates and nothing is stored. `replay` has no adapter field at all (a runtime guard also refuses one); a miss is
   `CacheMissError`. **There is no "record if missing" mode:** in CI it would turn a miss into a silent live call that
   needs a key, costs money and is not deterministic, it would mix live and replayed samples in one run that
   `runs.mode` cannot describe, and M5 could not detect replay-versus-replay.
7. **Byte-identical replay.** The compared bytes are UTF-8 of `canonicalJson` of the validated response: text, tool
   calls WITH their ids (the next turn's request references them), finish reason, usage, resolved model. `latencyMs`,
   `recordedAt`, `adapter`, `origin` and the request hash are in `meta`, never in the bytes.
8. **Errors.** Seven kinds. Retryable: `timeout`, `rate_limit`, `unavailable`. Not retryable: `auth`,
   `invalid_request`, `content_filter`, `unknown` (an unclassified failure reaches the DLQ instead of being hammered).
   `retryable` is derived from the kind. A `ProviderError` keeps no cause, no response and no headers: a fixed message
   per kind, a validated `httpStatus` and `retryAfterMs`, nothing else. The wrappers turn any other thrown value, and
   any response that fails the strict schema, into `ProviderError('unknown')` without reading the raw error.
   `CacheMissError`, `RecordingIntegrityError`, `InvalidRecordingKeyError` and `RequestValidationError` are not
   `ProviderError`s, carry no values, and so cannot be swallowed by generic retry handling (M3d must fail the run on
   `CacheMissError`).
9. **`content_filter`: one rule.** If the provider produced a completion that it flagged or truncated, that is a
   successful response with `finishReason: 'content_filter'`: agent behaviour that a check can score and that is
   recorded and replayed. If the provider refused the request and produced no completion, that is
   `ProviderError('content_filter')`. Both are non-retryable. The adapter (M3b-2) applies the rule.
10. **Secrets.** Credentials live only in an adapter's constructor (the fake keeps its key in a closure). The request,
    response and entry schemas are strict at every level, so a smuggled `headers` key is rejected, not stored. Tests
    scan every store byte and every thrown error's message, stack, JSON, `util.inspect` and pino output for a canary,
    with positive controls so the scanner can fail (X1, X1b, X2).
11. **Stores.** Both stores share one key validator and one `verifyEntry`. Key parts are validated before any I/O
    (org: lowercase UUID; recording id: `^[a-z0-9][a-z0-9-]{0,63}$`; hash: `^v1-[0-9a-f]{64}$`; sample index: integer
    0..999), and a failure names the field, never the value. Every read verifies the entry (schema, org, recording,
    sample, and that the request still hashes to its key) and throws `RecordingIntegrityError` instead of returning a
    silent miss. The file store uses an atomic put-if-absent (temp file, then `link()`), and its internal `entryPath()`
    asserts that the resolved path lies under `<root>/v1/orgs/<orgId>/recordings/`, a second layer that holds even if
    the validators are loosened (test F7; sabotage S16 shows only F7 sees its removal).
12. **Public surface.** The root entry exports the provider, request, response, error, hash, mode and store-factory
    APIs; `createMemoryRecordingStore` and `createFileRecordingStore` are typed and shaped as exactly `RecordingStore`
    (no `dump`, `writeRaw`, `count`, `readRaw`). `providerIdSchema`, `withoutUndefined`, `entryPath` and the entry
    helpers are not exported. **`@driftguard/providers/testing`** exports the fake provider and
    `createInspectableMemoryRecordingStore`, whose `dump()` returns the entries of EVERY org and whose `writeRaw`
    bypasses every check. **Production code must never import `@driftguard/providers/testing`.** M3c adds a lint rule
    in the consuming packages. The exact export lists of both entries are pinned by test A1.

## Known limitations

- **Input-side `content_filter` refusals are not replayable (errors are never recorded).** A request that the
  provider refused has no recording, so replay throws `CacheMissError` instead of reproducing the refusal. This fails
  loudly rather than silently, but a suite whose cases always hit an input-side refusal cannot be replayed. The M8
  security suite will hit refusals; the likely fix is a recorded refusal OUTCOME storing the kind only, no message.
  Hand-offs: M3c/OQ6 and M8 (`m3b1-notes.md`).
- The key covers OUR canonical request, not the bytes on the wire. A change of SDK or adapter defaults (M3b-2) is
  invisible to the key, so a stale hit is possible. The adapter id is stored in the entry's meta, not hashed.
- No real provider exists yet, so the mapping from HTTP/SDK errors to the seven kinds is untested, and whether the
  taxonomy fits M3d is a design claim.
- The file store is for development and tests. Its atomicity is tested within one process on one filesystem (it needs
  hard links); cross-process races and crash durability (no fsync) are not established, and anyone with filesystem
  access can read every org's files.
- Property tests sample shapes (seeded, not exhaustive). The golden canonical strings are hand-written; only their
  digests come from an independent tool (`sha256sum`).
- Identical RESPONSES are established, not identical SCORES (no check engine runs here). No performance is measured and
  there is no request-size cap yet.
- Per-sample entries duplicate the request, so storage grows with repeats times request size. This is not measured; the
  self-verifying entry is the reason for accepting it in the file and memory stores.

## Hand-offs for a database-backed store (nothing implemented here)

1. **Org isolation by RLS.** A DB store enforces the org with row-level security under `withTenant(orgId, ...)` (ADR
   0003). Per ADR 0009 the provider call must NEVER sit inside a `withTenant` transaction: `get` opens its own short
   transaction, the live call runs outside it, `putIfAbsent` opens another. The async-only `RecordingStore` interface
   has no transaction handle, so it cannot force the wrong shape. Verify-on-read stays as a second layer.
2. **Deletion and retention.** With D5 (`ON DELETE RESTRICT`, no app-role `DELETE`), deleting an org or project needs an
   explicit purge run by a privileged role. Requests and responses hold user prompts and model output, so retention and
   purge must be decided before any real data is recorded.
3. **Request duplication.** A DB store should keep the request once per (`recordingId`, `requestHash`) and reference it
   from the sample rows; M3c/M3d should measure the cost.

## Rejected alternatives (summary)

A folder inside `core` (core is pure domain rules imported everywhere; it would gain `node:fs`, provider contracts and
test fakes, and lose its own lint boundary); `apps/worker` (an app cannot be imported by packages, and both the runner
and the judge need providers); a hand-picked field list for the key (forgetting a field gives silent false hits); a
hybrid record-if-missing mode (above); recording errors in this slice (raises secrets-in-error questions, needs its own
slice); a fast-check dependency (a seeded hand-rolled generator was enough and adds no package).
