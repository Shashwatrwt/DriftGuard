import pg from 'pg';
import { afterEach, describe, expect, inject, it } from 'vitest';

import { bootstrap } from '../../src/bootstrap/bootstrap.js';
import { runMigrations } from '../../src/migrate/migrate.js';
import { createTestDatabase, OWNER_ROLE, urlFor } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';
import { dropAfter, pass, replyFatal, startDropProxy } from '../harness/drop-proxy.js';
import type { DropProxy, Rule } from '../harness/drop-proxy.js';
import { prepareCluster } from '../harness/prepare-cluster.js';
import type { PgHarness } from '../harness/types.js';

/**
 * Deterministic reproduction of "Connection terminated unexpectedly" in global setup (bc-12). A byte-count TCP
 * proxy (harness/drop-proxy.ts) sits in front of the shared container and drops a connection at an exact byte of
 * the client's stream: no sleeps, no timing race.
 *
 * NO TEST HERE FORWARDS CLUSTER-WRITING SQL. Admin connections are dropped at or before their handshake boundary,
 * readiness probes send only `SELECT 1`, and `runMigrations` is only ever passed through on a migrated clone,
 * where it is a no-op. Connections beyond a rule list are dropped at byte 0 (see drop-proxy.ts).
 *
 * Assertions are load-insensitive: byte counts and connection indexes are exact, attempt counts are not, and
 * deadlines are generous.
 */
const h = inject('pgHarness');

const proxies: DropProxy[] = [];
const databases: TestDb[] = [];

afterEach(async () => {
  for (const proxy of proxies.splice(0)) await proxy.close();
  for (const db of databases.splice(0)) await db.drop();
});

async function proxyFor(rules: Rule[] | ((index: number) => Rule)): Promise<DropProxy> {
  const proxy = await startDropProxy({ host: h.host, port: h.port }, rules);
  proxies.push(proxy);
  return proxy;
}

const via = (proxy: DropProxy): PgHarness => ({ ...h, host: proxy.host, port: proxy.port });

/** Runs `run` through a pass-through proxy and returns the round-trip boundaries it observed on connection 0. */
async function calibrate(run: (through: PgHarness) => Promise<void>): Promise<number[]> {
  const proxy = await proxyFor([pass()]);
  await run(via(proxy));
  const first = proxy.connections[0];
  if (first === undefined) throw new Error('calibration opened no connection');
  await first.closed;
  return first.readyAt;
}

/** Connect + SELECT 1 + end as `role` on `database`: the handshake of any client with the same user and database. */
async function probe(through: PgHarness, role: string, database: string): Promise<void> {
  const client = new pg.Client({ connectionString: urlFor(through, role, database) });
  await client.connect();
  try {
    await client.query('SELECT 1');
  } finally {
    await client.end();
  }
}

/** Client bytes after which the server has sent its first ReadyForQuery: the end of the handshake. */
async function handshakeBoundary(role: string, database: string): Promise<number> {
  const readyAt = await calibrate((through) => probe(through, role, database));
  const boundary = readyAt[0];
  if (boundary === undefined) throw new Error('calibration saw no ReadyForQuery');
  return boundary;
}

/**
 * Asserts that neither a logged line nor the rejection message carries a password or a connection URL. With
 * DG_SHOW_LOG=1 it also prints the captured lines and the error message to stderr (for the evidence files).
 */
function expectNoSecrets(lines: string[], error: unknown): void {
  if (process.env.DG_SHOW_LOG === '1') {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${lines.map((line) => `    | ${line}`).join('\n')}\n    => ${message}\n`);
  }
  const secrets = [h.superPassword, h.ownerPassword, h.appPassword, h.authPassword];
  const text = [...lines, error instanceof Error ? error.message : String(error)].join('\n');
  for (const secret of secrets) expect(text).not.toContain(secret);
  expect(text).not.toContain('postgres://');
}

describe('the drop proxy', () => {
  it('(P) is deterministic: equal handshake boundaries, and a drop at T forwards exactly T bytes', async () => {
    const first = await handshakeBoundary('postgres', 'postgres');
    const second = await handshakeBoundary('postgres', 'postgres');
    expect(second).toBe(first);

    const proxy = await proxyFor([dropAfter(first)]);
    const client = new pg.Client({ connectionString: urlFor(via(proxy), 'postgres', 'postgres') });
    client.on('error', () => undefined);
    await client.connect(); // the handshake completes: its bytes are all within the first `first` bytes
    await expect(client.query('SELECT 1')).rejects.toThrow(/Connection terminated unexpectedly/);
    const stats = proxy.connections[0];
    await stats?.closed;
    expect(stats?.clientBytes).toBe(first);
    await client.end();

    const atConnect = await proxyFor([dropAfter(0)]);
    const early = new pg.Client({
      connectionString: urlFor(via(atConnect), 'postgres', 'postgres'),
    });
    early.on('error', () => undefined);
    await expect(early.connect()).rejects.toThrow();
    expect(atConnect.connections[0]?.clientBytes).toBe(0);
  });
});

describe('bootstrap() and runMigrations() on a dropped connection', () => {
  it('(B) bootstrap: a drop right after the handshake rejects naming the step, with the cause kept', async () => {
    const db = await createTestDatabase({ template: false });
    databases.push(db);
    const boundary = await handshakeBoundary('postgres', db.name);
    const proxy = await proxyFor([dropAfter(boundary)]);

    const error: unknown = await bootstrap({
      adminUrl: urlFor(via(proxy), 'postgres', db.name),
      appPassword: h.appPassword,
      authPassword: h.authPassword,
      migratingRole: OWNER_ROLE,
    }).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      /^bootstrap: step "begin" failed: Connection terminated unexpectedly/,
    );
    expect((error as Error).cause).toBeInstanceOf(Error);
    expect(proxy.connections[0]?.clientBytes).toBe(boundary); // BEGIN was never forwarded
  });

  it.each([
    { name: 'right after the handshake', pick: (readyAt: number[]) => readyAt[0] },
    // For a migrated database the last two round trips of a run are drizzle's BEGIN and COMMIT, so the boundary
    // before BEGIN is derived from the calibration run (third from last), not hard-coded.
    { name: 'before drizzle BEGINs its transaction', pick: (readyAt: number[]) => readyAt.at(-3) },
  ])('(M) runMigrations: a drop $name rejects naming "apply migrations"', async ({ pick }) => {
    const db = await createTestDatabase();
    databases.push(db);
    const readyAt = await calibrate((through) =>
      runMigrations(urlFor(through, OWNER_ROLE, db.name)),
    );
    expect(readyAt.length).toBeGreaterThanOrEqual(4);
    const dropAt = pick(readyAt);
    if (dropAt === undefined) throw new Error('no drop point derived from the calibration run');

    const proxy = await proxyFor([dropAfter(dropAt)]);
    const error: unknown = await runMigrations(urlFor(via(proxy), OWNER_ROLE, db.name)).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      /^runMigrations: step "apply migrations" failed: Connection terminated unexpectedly/,
    );
    expect(proxy.connections[0]?.clientBytes).toBe(dropAt);
  });
});

describe('global setup readiness', () => {
  // 3 s deadline, 20 ms first backoff (doubling): several attempts even on a loaded machine, and a per-test timeout.
  const options = { readinessDeadlineMs: 3000, backoffMs: 20 };

  it('(G1) every connection dropped after the handshake: retried until the deadline, then rejected naming readiness', async () => {
    const boundary = await handshakeBoundary('postgres', 'postgres');
    const proxy = await proxyFor(() => dropAfter(boundary));
    const lines: string[] = [];

    const error: unknown = await prepareCluster(via(proxy), {
      ...options,
      log: (line) => lines.push(line),
    }).then(
      () => undefined,
      (e: unknown) => e,
    );

    const retryLines = lines.filter((line) => line.includes('retrying'));
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/step "readiness"/);
    expect(retryLines.length).toBeGreaterThanOrEqual(1);
    // attempts = connections opened; the last attempt fails the deadline and is not followed by a retry line.
    expect(retryLines.length).toBe(proxy.connections.length - 1);
    for (const connection of proxy.connections) {
      expect(connection.clientBytes).toBeLessThanOrEqual(boundary); // nothing past the handshake was forwarded
    }
    expectNoSecrets(lines, error);
  }, 20_000);

  it.each([
    {
      name: 'a connect-time FIN',
      first: dropAfter(0, 'fin'),
      seen: /Connection terminated unexpectedly/,
    },
    {
      name: 'a connect-time RST',
      first: dropAfter(0, 'rst'),
      seen: /ECONNRESET|Connection terminated unexpectedly/,
    },
    {
      name: 'a 57P03 (starting up)',
      first: replyFatal('57P03', 'the database system is starting up'),
      seen: /57P03/,
    },
  ])(
    '(G2) $name on the first attempt is retried once, visibly; the admin step is then never retried',
    async ({ first, seen }) => {
      const boundary = await handshakeBoundary('postgres', 'postgres');
      // #0 readiness fails, #1 readiness passes (SELECT 1 only), #2 is the admin connection: dropped at its
      // handshake boundary, so CREATE ROLE is never forwarded to the shared cluster.
      const proxy = await proxyFor([first, pass(), dropAfter(boundary)]);
      const lines: string[] = [];

      const error: unknown = await prepareCluster(via(proxy), {
        ...options,
        log: (line) => lines.push(line),
      }).then(
        () => undefined,
        (e: unknown) => e,
      );

      const retryLines = lines.filter((line) => line.includes('retrying'));
      expect(retryLines.length).toBeGreaterThanOrEqual(1);
      expect(retryLines[0]).toMatch(/step "readiness" attempt 1 failed after \d+ ms/);
      expect(retryLines[0]).toMatch(seen);
      // attempts = retries + 1 readiness connections, plus exactly one admin connection: the admin step is not retried.
      expect(proxy.connections.length).toBe(retryLines.length + 2);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/step "create owner role"/);
      expect(proxy.connections.at(-1)?.clientBytes).toBe(boundary);
      expectNoSecrets(lines, error);
    },
    20_000,
  );

  it('(G3) a non-transient connect error (53300) is not retried: one attempt, no retry line', async () => {
    const proxy = await proxyFor([replyFatal('53300', 'sorry, too many clients already')]);
    const lines: string[] = [];

    const error: unknown = await prepareCluster(via(proxy), {
      ...options,
      log: (line) => lines.push(line),
    }).then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/step "readiness"/);
    expect((error as Error).message).toMatch(/53300/);
    expect(lines.filter((line) => line.includes('retrying'))).toEqual([]);
    expect(proxy.connections.length).toBe(1);
    expectNoSecrets(lines, error);
  }, 20_000);
});
