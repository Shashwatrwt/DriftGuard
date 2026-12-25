import type { AuthInstance } from '@driftguard/auth';
import express from 'express';
import type { Express, RequestHandler } from 'express';

import type { Config } from './env.js';
import { authAllowlist } from './http/auth-allowlist.js';
import { clientIp } from './http/client-ip.js';
import { csrfGuard } from './http/csrf-guard.js';
import { infra, registerRoutes } from './http/define-route.js';
import type { ApiDatabase, RouteTable } from './http/define-route.js';
import { errorHandler, notFound } from './http/errors.js';
import { requestId } from './http/request-id.js';
import { requestLogger } from './http/request-logger.js';
import type { Logger } from './logging/logger.js';

export interface AppDeps {
  readonly auth: Pick<AuthInstance, 'handler' | 'resolvePrincipal'>;
  /** Routes see only `withMember` and `createOrgWithOwner` (ADR 0017). */
  readonly db: ApiDatabase;
  /** Every route of ours. `registerRoutes` is the only code that mounts them. */
  readonly routes: RouteTable;
  readonly logger: Logger;
  readonly config: Pick<Config, 'trustedOrigins' | 'trustProxyHops'>;
  /**
   * TEST-ONLY raw seam (M2a-3): lets a test mount a deliberately odd route (a thrower, a body logger). Production wiring
   * never passes it, and N10 proves the production app has no route that did not come from `routes`.
   */
  readonly mountRoutes?: (app: Express) => void;
  /** Monotonic milliseconds for the per-route limiters (tests inject a fake clock; production uses `performance.now`). */
  readonly now?: () => number;
}

/**
 * Mount order is part of the design (spec §5.1, §5.2), and N10 asserts it on the live stack:
 *   1 request id, 2 client address, 3 request log,
 *   4 `/api/auth/*splat`: ONE route layer whose own handler chain is [allowlist, CSRF guard, Better Auth], so the
 *     guard runs before Better Auth even though this layer sits before `express.json()` (Better Auth reads its own raw body),
 *   5 `express.json()`, 6 the CSRF guard again for everything of ours, 7 the registry routes, 8 the 404, 9 the error handler.
 * Every layer carries an `infra()` tag; the enumerator refuses an untagged one. No CORS: same-origin deployment.
 */
export function createApp(deps: AppDeps): Express {
  const { auth, db, routes, logger, config, mountRoutes, now } = deps;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxyHops === 0 ? false : config.trustProxyHops);

  const guard = infra('csrfGuard', csrfGuard(config.trustedOrigins));

  app.use(infra('requestId', requestId()));
  app.use(infra('clientIp', clientIp()));
  app.use(infra('requestLogger', requestLogger(logger)));

  const authHandler: RequestHandler = (req, res, next) => {
    auth.handler(req, res).catch(next);
  };
  app.all(
    '/api/auth/*splat',
    infra('authAllowlist', authAllowlist()),
    guard,
    infra('authHandler', authHandler),
  );

  app.use(infra('jsonBody', express.json({ limit: '100kb' })));
  app.use(guard);
  registerRoutes(app, routes, { auth, db, ...(now === undefined ? {} : { now }) });
  mountRoutes?.(app);

  app.use(infra('notFound', notFound));
  app.use(infra('errorHandler', errorHandler(logger)));
  return app;
}
