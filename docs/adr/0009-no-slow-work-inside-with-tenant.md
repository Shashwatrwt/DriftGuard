# ADR 0009: No slow work inside a `withTenant` callback

Status: accepted (M1b-1). Spec: `docs/M1_SPEC.md` §6 (r5).

## Context

`withTenant(orgId, fn)` opens a transaction, sets the tenant with `set_config('app.org_id', $1, true)`, runs `fn`
and commits. The setting is transaction-local on purpose (D17), so the transaction cannot be shorter than `fn`.
Everything `fn` waits for, the transaction holds: one pooled connection, and every row lock it has taken.

## Decision

**A `withTenant` callback does database work only, through the repositories it receives.** No LLM call, HTTP or
other network call, queue wait, sleep, file or other long-running work inside it.

Slow work goes outside, and results are written in a separate, short `withTenant`:

```ts
const input = await db.withTenant(org, (r) => r.cases.get(id)); // read, release the connection
const output = await callTheModel(input); // slow, no transaction open
await db.withTenant(org, (r) => r.results.insert({ ... })); // short write; idempotent
```

A retried write is made safe by idempotency keys and unique constraints (ADR 0004), not by keeping the
transaction open.

## Why

- The pool is small and shared by every tenant. A few callbacks waiting on a model for seconds exhaust it and
  stall unrelated tenants.
- A long transaction keeps its locks (for example on rows it inserted) and pins the vacuum horizon.
- If the process dies mid-call the transaction rolls back and the (paid) call is wasted; a short write after
  the call does not lose it.

## Enforcement today, and options not taken

The `Database.withTenant` doc comment states the rule; review enforces it. Not implemented, to revisit when the
runner (M3) and the first slow callers exist: a per-transaction `idle_in_transaction_session_timeout` /
`statement_timeout` set with `set_config(..., true)`; and a lint rule against network calls inside `withTenant`
callbacks (hard to do soundly: the call is usually several functions away). A wall-clock guard that aborts the
callback was rejected because aborting `fn` from outside cannot stop the work it started.

## Consequence

Every flow that mixes slow and database work is written as read, work, write. M3's runner is designed that way.
