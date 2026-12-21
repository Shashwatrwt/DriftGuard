import { createAuth } from '@driftguard/auth';
import type { AuthInstance, VerificationEmail } from '@driftguard/auth';
import type { Express } from 'express';
import type { DestinationStream } from 'pino';

import { createApp } from './app.js';
import { DevFileSink } from './email/dev-sink.js';
import type { EmailSink } from './email/sink.js';
import type { Config } from './env.js';
import { createLogger } from './logging/logger.js';
import type { Logger } from './logging/logger.js';
import { assertProductionSafe } from './production-safe.js';

export interface Services {
  readonly app: Express;
  readonly logger: Logger;
  readonly auth: AuthInstance;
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
  const app = createApp({
    auth,
    logger,
    config,
    ...(options.mountRoutes === undefined ? {} : { mountRoutes: options.mountRoutes }),
  });
  return {
    app,
    logger,
    auth,
    close: () => auth.close(),
  };
}

function sinkFor(config: Config): EmailSink {
  if (config.emailSink === 'dev') return new DevFileSink();
  throw new Error('the memory email sink is injected by tests and cannot be configured');
}
