import pg from 'pg';

/**
 * Test-only. A pool of ONE connection per `max` whose every statement text is recorded (lower-cased, whitespace
 * collapsed), by wrapping `client.query` on connect. Same technique as the P-A2 recorder in `with-member.test.ts`; it
 * adds no seam to production code. `pause` hooks (see `gating-pool.ts`) build on the same interception.
 */
export interface RecordingPool {
  readonly pool: pg.Pool;
  readonly statements: string[];
}

export function normaliseStatement(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function queryText(first: unknown): string {
  return typeof first === 'string' ? first : ((first as { text?: string } | null)?.text ?? '');
}

export function recordingPool(connectionString: string, max = 1): RecordingPool {
  const statements: string[] = [];
  const pool = new pg.Pool({ connectionString, max });
  pool.on('connect', (client) => {
    const target = client as unknown as { query: (...args: unknown[]) => unknown };
    const original = target.query.bind(client);
    target.query = (...args: unknown[]) => {
      statements.push(normaliseStatement(queryText(args[0])));
      return original(...args);
    };
  });
  return { pool, statements };
}
