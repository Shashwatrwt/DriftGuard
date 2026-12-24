import { createAuth } from '@driftguard/auth';
import type { AuthInstance, VerificationEmail } from '@driftguard/auth';
import { createDatabase } from '@driftguard/db';
import type { Database } from '@driftguard/db';
import type { Express } from 'express';
import type { DestinationStream } from 'pino';

import { createApp } from './app.js';
import { DevFileSink } from './email/dev-sink.js';
import type { EmailSink } from './email/sink.js';
import type { Config } from './env.js';
import type { ApiDatabase } from './http/define-route.js';
import { createLogger } from './logging/logger.js';
import type { Logger } from './logging/logger.js';
import { assertProductionSafe } from './production-safe.js';
import { ROUTES } from './routes/index.js';

export interface Services {
  readonly app: Express;
  readonly logger: Logger;
  readonly auth: AuthInstance;
  /** What routes get: `withMember` and `createOrgWithOwner` only. */
  readonly db: ApiDatabase;
  close(): Promise<void>;
}

export interface ComposeOptions {
  /** Tests inject the memory sink; otherwise the sink named by the configuration is built. */
  readonly emailSink?: EmailSink;
  /** Tests capture log lines here. */
  readonly logDestination?: DestinationStream;
  readonly mountRoutes?: (app: Express) => void;
}

/**
 * The one production wiring. Tests build the same graph through this function, with a memory sink and a capturing
 * log stream, so what they exercise is what ships. `assertProductionSafe` runs first: no start path skips it.
 */
export function buildServices(config: Config, options: ComposeOptions = {}): Services {
  assertProductionSafe(config);
  const logger = createLogger({
    level: config.logLevel,
    ...(options.logDestination === undefined ? {} : { destination: options.logDestination }),
  });
  const sink = options.emailSink ?? sinkFor(config);
  const authLog = logger.child({ component: 'better-auth' });
  const auth = createAuth({
    databaseUrl: config.databaseAuthUrl,
    secret: config.secret,
    baseURL: config.baseURL,
    trustedOrigins: config.trustedOrigins,
    production: config.production,
    sendVerificationEmail: (mail: VerificationEmail) =>
      sink.send({
        to: mail.to,
        subject: 'Verify your DriftGuard email address',
        body: `Open this link to verify your address:\n${mail.url}\n`,
      }),
    log: (level, message) => {
      authLog[level](message);
    },
  });
  // pg.Pool connects lazily, so building the services needs no database (probe P-B6 shows it).
  const database = createDatabase(config.databaseUrl);
  const db = toApiDatabase(database);
  const app = createApp({
    auth,
    db,
    routes: ROUTES,
    logger,
    config,
    ...(options.mountRoutes === undefined ? {} : { mountRoutes: options.mountRoutes }),
  });
  return {
    app,
    logger,
    auth,
    db,
    close: () => closeAll(auth, database),
  };
}

/**
 * RUNTIME layer of the `withTenant` ban (ADR 0017): a NEW object with exactly the two methods routes may use. A route
 * that casts its way to `db.withTenant(...)` finds `undefined`, not the real method.
 */
export function toApiDatabase(database: Database): ApiDatabase {
  return {
    withMember: (input, fn) => database.withMember(input, fn),
    createOrgWithOwner: (userId, input) => database.createOrgWithOwner(userId, input),
  };
}

/** Both pools are always attempted, even if the first fails to close. */
async function closeAll(auth: AuthInstance, database: Database): Promise<void> {
  const results = await Promise.allSettled([auth.close(), database.close()]);
  const failed = results.filter((result) => result.status === 'rejected').length;
  if (failed > 0) throw new Error(`shutdown: ${String(failed)} pool(s) failed to close`);
}

function sinkFor(config: Config): EmailSink {
  if (config.emailSink === 'dev') return new DevFileSink();
  throw new Error('the memory email sink is injected by tests and cannot be configured');
}
