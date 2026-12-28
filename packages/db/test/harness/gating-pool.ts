import pg from 'pg';

import { normaliseStatement, queryText } from './recording-pool.js';

/**
 * Test-only. A ONE-connection pool whose statements can be PAUSED at a named point, so a test decides the exact
 * interleaving of two or more transactions instead of hoping a race happens. Same interception as the P-A2 recorder
 * (`client.query` wrapped on connect): production code has no seam for it.
 *
 *   const gate = new Gate(url);
 *   const readDone = gate.pauseAfter(/from "memberships"/);   // armed BEFORE the call starts
 *   const call = withMember(gate.pool, input, fn, { lockTimeoutMs: 15_000 });
 *   await readDone.reached;                                    // the transaction has read its role and is parked
 *   readDone.release();                                        // ... and goes on
 *
 * Pauses are one-shot and are matched in the order they were armed, against the normalised (lower-case, single-space)
 * statement text. `pid` is the backend process id of the connection, for `pg_blocking_pids`.
 */
export interface Pause {
  /** Resolves when the transaction is parked at this point. */
  readonly reached: Promise<void>;
  /** Lets the parked transaction continue. */
  release(): void;
}

interface Armed {
  readonly when: 'before' | 'after';
  readonly pattern: RegExp;
  readonly onReached: () => void;
  readonly released: Promise<void>;
  readonly release: () => void;
  used: boolean;
}

export class Gate {
  readonly pool: pg.Pool;
  private backendPid: number | null = null;
  private closed = false;
  private readonly armed: Armed[] = [];
  /** Every statement this connection sent, in order (normalised). */
  readonly statements: string[] = [];

  constructor(
    connectionString: string,
    readonly label = 'gate',
  ) {
    this.pool = new pg.Pool({ connectionString, max: 1 });
    this.pool.on('connect', (client) => {
      this.backendPid = (client as unknown as { processID: number }).processID;
      const target = client as unknown as { query: (...args: unknown[]) => unknown };
      const original = target.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
      target.query = (...args: unknown[]) => {
        if (typeof args[args.length - 1] === 'function') return original(...args); // callback style: not used by drizzle
        const text = normaliseStatement(queryText(args[0]));
        this.statements.push(text);
        const hit = (when: 'before' | 'after'): Armed | undefined =>
          this.armed.find((a) => !a.used && a.when === when && a.pattern.test(text));
        const before = hit('before');
        const run = async (): Promise<unknown> => {
          if (before !== undefined) {
            before.used = true;
            before.onReached();
            await before.released;
          }
          const result = await original(...args);
          const after = hit('after');
          if (after !== undefined) {
            after.used = true;
            after.onReached();
            await after.released;
          }
          return result;
        };
        return run();
      };
    });
  }

  get pid(): number {
    if (this.backendPid === null)
      throw new Error(`${this.label}: no connection has been opened yet`);
    return this.backendPid;
  }

  private arm(when: 'before' | 'after', pattern: RegExp): Pause {
    let onReached!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => {
      onReached = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.armed.push({ when, pattern, onReached, released, release, used: false });
    return { reached, release };
  }

  /** Parks the transaction right AFTER the first not-yet-used statement matching `pattern` has completed. */
  pauseAfter(pattern: RegExp): Pause {
    return this.arm('after', pattern);
  }
  /** Parks the transaction right BEFORE the first not-yet-used statement matching `pattern` is sent. */
  pauseBefore(pattern: RegExp): Pause {
    return this.arm('before', pattern);
  }

  /** Releases every armed pause that has not been released yet and ends the pool (test cleanup, never hangs). */
  async close(): Promise<void> {
    for (const a of this.armed) a.release();
    if (this.closed) return;
    this.closed = true;
    await this.pool.end();
  }
}
