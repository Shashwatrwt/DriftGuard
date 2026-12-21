import type { AuthInstance } from '@driftguard/auth';
import express from 'express';
import type { Express } from 'express';

import type { Config } from './env.js';
import { authAllowlist } from './http/auth-allowlist.js';
import { clientIp } from './http/client-ip.js';
import { csrfGuard } from './http/csrf-guard.js';
import { errorHandler, notFound } from './http/errors.js';
import { requestId } from './http/request-id.js';
import { requestLogger } from './http/request-logger.js';
import type { Logger } from './logging/logger.js';

export interface AppDeps {
  readonly auth: Pick<AuthInstance, 'handler'>;
  readonly logger: Logger;
  readonly config: Pick<Config, 'trustedOrigins' | 'trustProxyHops'>;
  /** M2b hangs its routes here. Mounted after the body parser and the CSRF guard, before the 404. */
  readonly mountRoutes?: (app: Express) => void;
}

/**
 * Mount order is part of the design (spec §5.1, §5.2): request id, client address, request log, then
 * `/api/auth/*` (allowlist, CSRF guard, Better Auth) BEFORE `express.json()` so Better Auth reads its own raw
 * body, then everything of ours behind the body parser and the same guard. No CORS: same-origin deployment.
 */
export function createApp(deps: AppDeps): Express {
  const { auth, logger, config, mountRoutes } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops === 0 ? false : config.trustProxyHops);

  const guard = csrfGuard(config.trustedOrigins);

  app.use(requestId());
  app.use(clientIp());
  app.use(requestLogger(logger));

  app.all('/api/auth/*splat', authAllowlist(), guard, (req, res, next) => {
    auth.handler(req, res).catch(next);
  });

  app.use(express.json({ limit: '100kb' }));
  app.use(guard);
  mountRoutes?.(app);

  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
