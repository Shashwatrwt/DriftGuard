import { randomBytes } from 'node:crypto';

import { createAuth } from '@driftguard/auth';
import { createDatabase } from '@driftguard/db';
import type { Express } from 'express';

import { expect } from 'vitest';

import { createApp } from '../../src/app.js';
import { buildServices, toApiDatabase } from '../../src/compose.js';
import { MemorySink } from '../../src/email/memory-sink.js';
import { registerRoutes } from '../../src/http/define-route.js';
import type { ApiDatabase, RouteDeps, RouteTable } from '../../src/http/define-route.js';
import { createLogger } from '../../src/logging/logger.js';
import type { Logger } from '../../src/logging/logger.js';
import { ROUTES } from '../../src/routes/index.js';
import { createTestDatabase } from '../../../../packages/db/test/harness/test-db.js';
import type { TestDb } from '../../../../packages/db/test/harness/test-db.js';
import { countAllRows } from '../../../../packages/db/test/harness/owner-read.js';
import { captureLogs, testConfig } from './capture.js';
import type { LogCapture } from './capture.js';
import { listen } from './http.js';
import type { HttpResult, RequestSpec, TestServer } from './http.js';
import { recordProbe } from './probe-log.js';

/** A throwaway password that satisfies minPasswordLength 12. Not a credential. */
export const TEST_PASSWORD = 'correct horse battery staple';

export interface StackOptions {
  /** Production-mode cookies and https origin. Built from parts, because `assertProductionSafe` rightly refuses a test sink. */
  readonly production?: boolean;
  readonly trustProxyHops?: number;
  readonly mountRoutes?: (app: Express) => void;
  /**
   * TEST-ONLY routes (see probe-routes.ts), mounted through the raw `mountRoutes` seam with the production pipeline.
   * The seam runs inside `createApp`, before the services exist, so the dependencies are looked up lazily.
   */
  readonly probeRoutes?: RouteTable;
}

export interface Stack {
  readonly db: TestDb;
  /** The Express app under test (N10 walks its router stack). */
  readonly app: Express;
  readonly server: TestServer;
  readonly mail: MemorySink;
  readonly logs: LogCapture;
  /** The logger the app itself uses (writes to `logs`): for redaction controls. */
  readonly logger: Logger;
  readonly origin: string;
  /** Raw request. Nothing is added to it. */
  request(spec: RequestSpec): Promise<HttpResult>;
  /** JSON request carrying the trusted Origin and Content-Type unless `headers` overrides them. */
  json(
    method: string,
    path: string,
    body: unknown,
    options?: { from?: string; headers?: Readonly<Record<string, string | undefined>> },
  ): Promise<HttpResult>;
  count(table: string): Promise<number>;
  close(): Promise<void>;
}

/** The real app over HTTP, the real Better Auth on the driftguard_auth role, in a fresh migrated database. */
export async function openStack(options: StackOptions = {}): Promise<Stack> {
  const started = performance.now();
  const stack = await openStackUntimed(options);
  // Hook-time evidence (owner request): how long this file's stack setup took, against the 120 s hookTimeout. Only the
  // stack is timed here; a file that registers users in its own beforeAll adds that on top (see `recordHookTime`).
  recordHookTime('openStack', started);
  return stack;
}

/** Appends `{ file, step, ms }` to the probe log (no-op without PROBE_LOG). The file name is the vitest test path's base name. */
export function recordHookTime(step: string, startedAt: number): void {
  const path = expect.getState().testPath ?? 'unknown';
  recordProbe('hook-time', {
    file: path.slice(path.lastIndexOf('/') + 1),
    step,
    ms: Math.round(performance.now() - startedAt),
  });
}

async function openStackUntimed(options: StackOptions): Promise<Stack> {
  const db = await createTestDatabase();
  const production = options.production ?? false;
  const origin = production ? 'https://app.example.test' : 'http://localhost:3000';
  const config = testConfig({
    databaseAuthUrl: db.authUrl,
    databaseUrl: db.appUrl,
    production,
    nodeEnv: production ? 'production' : 'test',
    baseURL: origin,
    trustedOrigins: [origin],
    trustProxyHops: options.trustProxyHops ?? 0,
  });
  const mail = new MemorySink();
  const logs = captureLogs();

  // Probe routes are mounted through the raw seam inside `createApp`, before the services exist: look the deps up lazily.
  let live: RouteDeps | undefined;
  const lazy: RouteDeps = {
    auth: {
      resolvePrincipal: (headers) => needDeps().auth.resolvePrincipal(headers),
    },
    db: {
      withMember: (input, fn) => needDeps().db.withMember(input, fn),
      createOrgWithOwner: (userId, input) => needDeps().db.createOrgWithOwner(userId, input),
    } satisfies ApiDatabase,
  };
  function needDeps(): RouteDeps {
    if (live === undefined) throw new Error('probe route called before the stack was built');
    return live;
  }
  const probeRoutes = options.probeRoutes;
  const seam: ((app: Express) => void) | undefined =
    options.mountRoutes === undefined && probeRoutes === undefined
      ? undefined
      : (target) => {
          options.mountRoutes?.(target);
          if (probeRoutes !== undefined) registerRoutes(target, probeRoutes, lazy);
        };

  let app: Express;
  let close: () => Promise<void>;
  let logger: Logger;
  if (production) {
    logger = createLogger({ level: 'info', destination: logs });
    const auth = createAuth({
      databaseUrl: config.databaseAuthUrl,
      secret: config.secret,
      baseURL: config.baseURL,
      trustedOrigins: config.trustedOrigins,
      production: true,
      sendVerificationEmail: (m) => mail.send({ to: m.to, subject: 'Verify', body: m.url }),
      log: (level, message) => {
        logger[level](message);
      },
    });
    const database = createDatabase(config.databaseUrl);
    const apiDb = toApiDatabase(database);
    live = { auth, db: apiDb };
    app = createApp({
      auth,
      db: apiDb,
      routes: ROUTES,
      logger,
      config,
      ...(seam === undefined ? {} : { mountRoutes: seam }),
    });
    close = async () => {
      await auth.close();
      await database.close();
    };
  } else {
    const services = buildServices(config, {
      emailSink: mail,
      logDestination: logs,
      ...(seam === undefined ? {} : { mountRoutes: seam }),
    });
    live = { auth: services.auth, db: services.db };
    app = services.app;
    logger = services.logger;
    close = () => services.close();
  }
  const server = await listen(app);

  return {
    db,
    app,
    server,
    mail,
    logs,
    logger,
    origin,
    request: (spec) => server.request(spec),
    json: (method, path, body, opts = {}) =>
      server.request({
        method,
        path,
        headers: { origin, 'content-type': 'application/json', ...opts.headers },
        body: JSON.stringify(body),
        ...(opts.from === undefined ? {} : { from: opts.from }),
      }),
    count: (table) => countAllRows(db.ownerUrl, table),
    async close() {
      await server.close();
      await close();
      await db.drop();
    },
  };
}

/** Loopback source addresses are all local on Linux; each test takes its own so limiter buckets never overlap. */
export function addressBook(secondOctet: number): () => string {
  let n = 0;
  return () => {
    n += 1;
    return `127.${String(secondOctet)}.${String(Math.floor(n / 250))}.${String((n % 250) + 1)}`;
  };
}

export function uniqueEmail(label = 'user'): string {
  return `${label}-${randomBytes(6).toString('hex')}@example.test`;
}

/** `name=value` pairs of every Set-Cookie, joined as a request Cookie header. */
export function cookieHeader(res: HttpResult): string {
  return res.setCookie
    .map((c) => c.split(';')[0] ?? '')
    .filter((c) => c !== '')
    .join('; ');
}

/** The Set-Cookie line of the session token, whatever its prefix. */
export function sessionSetCookie(res: HttpResult): string | undefined {
  return res.setCookie.find((c) => (c.split(';')[0] ?? '').includes('session_token='));
}

export interface Registered {
  readonly email: string;
  readonly password: string;
  readonly verifyToken: string;
}

/** Sign up and verify through the mailed link, all over HTTP from one address (1 sign-up + 1 verify on its buckets). */
export async function registerVerified(
  stack: Stack,
  from: string,
  email = uniqueEmail(),
  password = TEST_PASSWORD,
): Promise<Registered> {
  const signUp = await stack.json(
    'POST',
    '/api/auth/sign-up/email',
    { name: 'Test User', email, password },
    { from },
  );
  if (signUp.status !== 200) throw new Error(`sign-up failed: ${String(signUp.status)}`);
  const message = await stack.mail.waitFor(email);
  const link = /https?:\/\/\S+/.exec(message.body)?.[0];
  if (link === undefined) throw new Error('no link in the verification mail');
  const url = new URL(link);
  const verify = await stack.request({ path: `${url.pathname}${url.search}`, from });
  if (verify.status >= 400) throw new Error(`verify failed: ${String(verify.status)}`);
  return { email, password, verifyToken: url.searchParams.get('token') ?? '' };
}

export function signIn(
  stack: Stack,
  from: string,
  email: string,
  password: string,
): Promise<HttpResult> {
  return stack.json('POST', '/api/auth/sign-in/email', { email, password }, { from });
}
