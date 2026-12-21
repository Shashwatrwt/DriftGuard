import * as authSchema from '@driftguard/db/auth-schema';
import type { BetterAuthOptions } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { v7 as uuidv7 } from 'uuid';

import { scrubLogText } from './logger.js';

/** Header the API overwrites with the Express-resolved client address; the limiter reads only this one. */
export const CLIENT_IP_HEADER = 'x-driftguard-client-ip';

/** Table names Better Auth addresses through `modelName` (they are also the Drizzle export identifiers). */
export const MODEL_NAMES = {
  user: 'auth_users',
  session: 'auth_sessions',
  account: 'auth_accounts',
  verification: 'auth_verifications',
} as const;

export interface VerificationEmail {
  readonly to: string;
  readonly url: string;
  readonly token: string;
}

export type AuthLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AuthConfig {
  /** `DATABASE_AUTH_URL`: the driftguard_auth role. Never the app or owner role. */
  readonly databaseUrl: string;
  /** At least 32 characters. Generated per process in tests; a real value only ever comes from the environment. */
  readonly secret: string;
  readonly baseURL: string;
  readonly trustedOrigins: readonly string[];
  /** Explicit rather than read from NODE_ENV so tests can exercise both modes in one process. */
  readonly production: boolean;
  /**
   * Called when a verification email must go out. NOT awaited by Better Auth's request path (docs: timing).
   * A rejected promise is logged without the address, URL or token.
   */
  readonly sendVerificationEmail: (email: VerificationEmail) => void | Promise<void>;
  /** Receives Better Auth's log lines (level warn and above), already scrubbed of e-mail addresses. */
  readonly log?: (level: AuthLogLevel, message: string) => void;
  /** Test hook: every SQL statement the auth pool issues (Drizzle logger), used by probe U8. */
  readonly onStatement?: (sql: string, params: readonly unknown[]) => void;
}

export type AuthDatabase = NodePgDatabase<typeof authSchema>;

/**
 * The single place the instance is configured (M2 spec §5.1). Shared by `createAuth` and by the schema-drift
 * test, so `auth generate` runs against the shipping options and not a copy.
 */
export function buildAuthOptions(config: AuthConfig, db: AuthDatabase): BetterAuthOptions {
  if (config.secret.length < 32) throw new Error('auth: secret must be at least 32 characters');
  const log = config.log;
  return {
    appName: 'DriftGuard',
    secret: config.secret,
    baseURL: config.baseURL,
    trustedOrigins: [...config.trustedOrigins],
    telemetry: { enabled: false },
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: authSchema,
      // Sign-up inserts a user and a credential account; without a transaction a failure between the two
      // leaves an address that can neither sign up again nor sign in (probe: sign-up atomicity).
      transaction: true,
    }),
    user: { modelName: MODEL_NAMES.user },
    session: {
      modelName: MODEL_NAMES.session,
      // Invariant I1: revocation and removal take effect on the next request, so no cached session.
      cookieCache: { enabled: false },
    },
    account: { modelName: MODEL_NAMES.account },
    verification: { modelName: MODEL_NAMES.verification },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      // Needed for sign-up enumeration protection: the response must carry no session token.
      autoSignIn: false,
      minPasswordLength: 12,
    },
    emailVerification: {
      sendVerificationEmail: ({ user, url, token }) => {
        // Deliberately not awaited: awaiting makes "address exists" measurably slower than "does not".
        void Promise.resolve()
          .then(() => config.sendVerificationEmail({ to: user.email, url, token }))
          .catch((error: unknown) => {
            log?.('error', `verification email delivery failed: ${scrubLogText(describe(error))}`);
          });
        return Promise.resolve();
      },
    },
    rateLimit: {
      enabled: true, // Better Auth's default is off outside production (spec §5.1)
      storage: 'memory', // there is no rate-limit table (spec §3.1: four tables)
      customRules: {
        // Spec §5.3. Better Auth's built-in rules are 3/10 s for sign-up and 3/60 s for resend.
        '/sign-up/email': { window: 600, max: 5 },
        '/send-verification-email': { window: 600, max: 5 },
      },
    },
    advanced: {
      database: { generateId: () => uuidv7() },
      useSecureCookies: config.production,
      // Better Auth defaults this to `true` when NODE_ENV=test (create-context.mjs), which also switches off its
      // CSRF check. Explicit `false` makes the layer-1 checks (spec §5.2) behave the same in tests and production.
      disableOriginCheck: false,
      // Any client can send X-Forwarded-For. Only a header our own server overwrites is read (spec §5.3).
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    logger: {
      level: 'warn', // 'info' includes "Sign-up attempt for existing email: <address>"
      log: (level, message, ...args) => {
        if (log === undefined) return;
        const detail = args.map((a) => scrubLogText(describe(a))).join(' ');
        log(level, scrubLogText(`${message} ${detail}`.trim()));
      },
    },
  };
}

function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (typeof value === 'string') return value;
  return typeof value;
}
