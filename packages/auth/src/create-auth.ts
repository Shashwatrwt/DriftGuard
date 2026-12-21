import type { IncomingHttpHeaders } from 'node:http';

import type { Principal } from '@driftguard/core';
import * as authSchema from '@driftguard/db/auth-schema';
import { betterAuth } from 'better-auth';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { buildAuthOptions } from './options.js';
import type { AuthConfig } from './options.js';

export type Auth = ReturnType<typeof betterAuth>;

export interface AuthInstance {
  /** The Better Auth instance. Exposed for tests and for @driftguard/auth's own probes; apps use the rest. */
  readonly auth: Auth;
  /** Node `(req, res)` handler for `app.all('/api/auth/*splat', handler)`, mounted before `express.json()`. */
  readonly handler: ReturnType<typeof toNodeHandler>;
  /** Identity only (spec §4.1 step 1): no role, no org. `null` when the cookie names no live session. */
  resolvePrincipal(headers: IncomingHttpHeaders): Promise<Principal | null>;
  /** Ends the auth pool. */
  close(): Promise<void>;
}

/**
 * Better Auth on its own `pg.Pool` as driftguard_auth (spec §3.2, D-M2-7). This is the only module in the
 * repository that constructs Better Auth.
 */
export function createAuth(config: AuthConfig): AuthInstance {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });
  // An idle-client error must not crash the process; the next query reports the real failure.
  pool.on('error', (error) => {
    config.log?.('error', `auth pool error: ${error.name}`);
  });
  const onStatement = config.onStatement;
  const db = drizzle(pool, {
    schema: authSchema,
    ...(onStatement === undefined
      ? {}
      : {
          logger: {
            logQuery: (query: string, params: unknown[]) => {
              onStatement(query, params);
            },
          },
        }),
  });
  const auth = betterAuth(buildAuthOptions(config, db));

  return {
    auth,
    handler: toNodeHandler(auth),
    async resolvePrincipal(headers) {
      const session = await auth.api.getSession({ headers: fromNodeHeaders(headers) });
      if (session === null) return null;
      return {
        kind: 'user',
        userId: session.user.id,
        sessionId: session.session.id,
        emailVerified: session.user.emailVerified,
        sessionCreatedAt: new Date(session.session.createdAt),
      };
    },
    async close() {
      await pool.end();
    },
  };
}
