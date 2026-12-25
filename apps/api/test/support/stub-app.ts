import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

import type { Principal } from '@driftguard/core';
import type { Express } from 'express';

import { createApp } from '../../src/app.js';
import type { ApiDatabase, RouteTable } from '../../src/http/define-route.js';
import { createLogger } from '../../src/logging/logger.js';
import type { Logger } from '../../src/logging/logger.js';
import { captureLogs } from './capture.js';
import type { LogCapture } from './capture.js';
import { listen } from './http.js';
import type { TestServer } from './http.js';

export const ORIGIN = 'http://localhost:3000';
export const JSON_HEADERS = { origin: ORIGIN, 'content-type': 'application/json' } as const;

export interface StubApp {
  readonly app: Express;
  readonly server: TestServer;
  readonly logs: LogCapture;
  readonly logger: Logger;
  /** Requests that reached the (stub) Better Auth handler. */
  readonly handled: {
    method: string | undefined;
    url: string | undefined;
    clientIp: string | undefined;
  }[];
  close(): Promise<void>;
}

export interface StubOptions {
  readonly trustProxyHops?: number;
  readonly mountRoutes?: (app: Express) => void;
  /** Replaces the stub handler (for example with the real Better Auth handler wrapped in a spy). */
  readonly handler?: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  /** The session lookup. Default: nobody is signed in. */
  readonly resolvePrincipal?: (headers: IncomingHttpHeaders) => Promise<Principal | null>;
  /** The database the routes see. Default: every method rejects, so an unexpected call fails the test. */
  readonly db?: ApiDatabase;
  /** The registry. Default: no routes. */
  readonly routes?: RouteTable;
  /** The limiters' clock (monotonic ms). Default: `performance.now`. */
  readonly now?: () => number;
}

const UNEXPECTED_DB: ApiDatabase = {
  withMember: () => Promise.reject(new Error('stub db: withMember was not expected')),
  createOrgWithOwner: () =>
    Promise.reject(new Error('stub db: createOrgWithOwner was not expected')),
};

/** The real `createApp` with a stub Better Auth handler: Docker-free, and it records what reached the handler. */
export async function openStubApp(options: StubOptions = {}): Promise<StubApp> {
  const logs = captureLogs();
  const logger = createLogger({ level: 'info', destination: logs });
  const handled: StubApp['handled'] = [];
  const handler =
    options.handler ??
    ((req: IncomingMessage, res: ServerResponse): Promise<void> => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ stub: true }));
      return Promise.resolve();
    });
  const app = createApp({
    auth: {
      handler: (req, res) => {
        const header = req.headers['x-driftguard-client-ip'];
        handled.push({
          method: req.method,
          url: req.url,
          clientIp: typeof header === 'string' ? header : undefined,
        });
        return handler(req, res);
      },
      resolvePrincipal: options.resolvePrincipal ?? (() => Promise.resolve(null)),
    },
    db: options.db ?? UNEXPECTED_DB,
    routes: options.routes ?? [],
    logger,
    config: { trustedOrigins: [ORIGIN], trustProxyHops: options.trustProxyHops ?? 0 },
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.mountRoutes === undefined ? {} : { mountRoutes: options.mountRoutes }),
  });
  const server = await listen(app);
  return { app, server, logs, logger, handled, close: () => server.close() };
}
