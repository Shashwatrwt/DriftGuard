import type { Config } from './env.js';

const LOCAL_HOST =
  /^(localhost|.+\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|\[::ffff:127\..+\])$/i;

function isLocal(url: string): boolean {
  try {
    return LOCAL_HOST.test(new URL(url).hostname);
  } catch {
    return true; // an unparseable URL is not something to start production with
  }
}

/**
 * Production refuses configuration that is only safe on a developer machine (spec T15, N21). Reasons are named,
 * values are not: the message is safe to log.
 *
 * Beyond the spec (cheap, removable): a non-https base URL (the `__Secure-` cookie needs https) and a secret that
 * still contains the `.env.example` placeholder text.
 */
export function assertProductionSafe(config: Config): void {
  if (!config.production) return;
  const problems: string[] = [];
  // Every sink that exists (`dev`, `memory`) is development-only. When M9 adds a provider this becomes a check.
  problems.push(`email sink "${config.emailSink}" is not allowed (no production sink exists yet)`);
  if (isLocal(config.baseURL)) problems.push('BETTER_AUTH_URL is a local address');
  if (!config.baseURL.startsWith('https://')) problems.push('BETTER_AUTH_URL is not https');
  if (config.trustedOrigins.some(isLocal))
    problems.push('TRUSTED_ORIGINS contains a local address');
  if (config.secret.length < 32) problems.push('BETTER_AUTH_SECRET is shorter than 32 characters');
  if (config.secret.includes('change-me')) problems.push('BETTER_AUTH_SECRET is the placeholder');
  if (problems.length > 0)
    throw new Error(`refusing to start in production: ${problems.join('; ')}`);
}
