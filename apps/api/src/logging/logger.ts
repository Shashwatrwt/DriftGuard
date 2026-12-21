import { scrubLogText } from '@driftguard/auth';
import pino from 'pino';
import type { DestinationStream, Logger } from 'pino';

export type { Logger };

const DGT_TOKEN = /\bdgt_[A-Za-z0-9]+/g;

/**
 * Second layer behind Pino's path redaction, which only sees keys, not values: API-token strings (`dgt_…`,
 * spec §6), e-mail addresses, JWT-shaped verification tokens and long url-safe strings.
 */
export function scrub(text: string): string {
  return scrubLogText(text.replace(DGT_TOKEN, '[redacted]'));
}

function deepScrub(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrub(value);
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => deepScrub(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, deepScrub(item, depth + 1)]),
  );
}

/** Keys redacted wherever they appear one level down, and at the top level. */
const SECRET_KEYS = [
  'cookie',
  'set-cookie',
  'authorization',
  'password',
  'newPassword',
  'currentPassword',
  'token',
  'secret',
];

const REDACT_PATHS = [
  'req.headers.cookie',
  'req.headers.authorization',
  'res.headers["set-cookie"]',
  ...SECRET_KEYS.map((key) => (key.includes('-') ? `["${key}"]` : key)),
  ...SECRET_KEYS.map((key) => (key.includes('-') ? `*["${key}"]` : `*.${key}`)),
];

export interface LoggerOptions {
  readonly level: string;
  /** Tests pass a capturing stream; production writes to stdout. */
  readonly destination?: DestinationStream;
}

export function createLogger(options: LoggerOptions): Logger {
  const config = {
    level: options.level,
    base: { service: 'api' },
    redact: { paths: REDACT_PATHS, censor: '[Redacted]' },
    formatters: {
      log: (object: Record<string, unknown>) => deepScrub(object) as Record<string, unknown>,
    },
    hooks: {
      logMethod(this: Logger, args: unknown[], method: (...a: unknown[]) => void) {
        method.apply(
          this,
          args.map((arg) => (typeof arg === 'string' ? scrub(arg) : arg)),
        );
      },
    },
  };
  return options.destination === undefined
    ? pino(config as pino.LoggerOptions)
    : pino(config as pino.LoggerOptions, options.destination);
}
