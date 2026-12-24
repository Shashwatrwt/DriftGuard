import { z } from 'zod';

/** `dev` is the only sink the environment can select today; `memory` exists for tests and is injected, never configured. */
export type EmailSinkKind = 'dev' | 'memory';

export interface Config {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly production: boolean;
  readonly logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';
  /** At least 32 characters. Never logged, never echoed in an error. */
  readonly secret: string;
  readonly baseURL: string;
  /** Normalised origins (scheme://host[:port], no path). Used by Better Auth and by the CSRF guard. */
  readonly trustedOrigins: readonly string[];
  readonly emailSink: EmailSinkKind;
  readonly port: number;
  /** Express `trust proxy` hop count; 0 trusts nothing and uses the socket address. */
  readonly trustProxyHops: number;
  /** The driftguard_auth role. */
  readonly databaseAuthUrl: string;
  /** The driftguard_app role: tenant data, reached only through `withMember` and `createOrgWithOwner`. */
  readonly databaseUrl: string;
}

const httpUrl = z
  .url()
  .refine((value) => value.startsWith('http://') || value.startsWith('https://'), 'http(s) only');

/** A bare origin: parsing it and re-serialising gives the same string (no path, no trailing slash, no userinfo). */
const bareOrigin = httpUrl.refine((value) => {
  try {
    return new URL(value).origin === value;
  } catch {
    return false;
  }
}, 'must be a bare origin such as https://app.example.com');

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: httpUrl,
  TRUSTED_ORIGINS: z
    .string()
    .transform((value) =>
      value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part !== ''),
    )
    .pipe(z.array(bareOrigin).min(1)),
  EMAIL_SINK: z.enum(['dev']),
  API_PORT: z.coerce.number().int().min(1).max(65535),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  DATABASE_AUTH_URL: httpUrlOrPostgres(),
  DATABASE_URL: httpUrlOrPostgres(),
});

function httpUrlOrPostgres(): z.ZodString {
  // postgres:// URLs are valid URLs; the scheme is checked here, not by `httpUrl`.
  return z.string().refine((value) => /^postgres(ql)?:\/\//.test(value), 'postgres URL');
}

/**
 * Validates the environment at the boundary. A failure names the offending variables only: a value (secret,
 * connection string) never appears in the message.
 */
export function loadConfig(
  source: Readonly<Record<string, string | undefined>> = process.env,
): Config {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const names = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? 'env')))];
    throw new Error(`invalid configuration: ${names.join(', ')}`);
  }
  const env = parsed.data;
  return Object.freeze({
    nodeEnv: env.NODE_ENV,
    production: env.NODE_ENV === 'production',
    logLevel: env.LOG_LEVEL,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: Object.freeze([...env.TRUSTED_ORIGINS]),
    emailSink: env.EMAIL_SINK,
    port: env.API_PORT,
    trustProxyHops: env.TRUST_PROXY_HOPS,
    databaseAuthUrl: env.DATABASE_AUTH_URL,
    databaseUrl: env.DATABASE_URL,
  });
}
