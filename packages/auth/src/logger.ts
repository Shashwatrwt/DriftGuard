/**
 * Better Auth writes free-text log lines that can embed the submitted address ("Sign-up attempt for existing
 * email: a@b.c"). Spec §7 and T9: never log the submitted email. Every line passes through this before it
 * reaches our logger; it is a second layer behind `logger.level = 'warn'`, not a substitute for it.
 */
const EMAIL = /[^\s@<>"',;:()[\]]+@[^\s@<>"',;:()[\]]+/g;
// JWT-shaped (verification tokens) and long url-safe strings (session tokens, secrets).
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const LONG_TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;

export function scrubLogText(text: string): string {
  return text.replace(JWT, '[token]').replace(EMAIL, '[email]').replace(LONG_TOKEN, '[redacted]');
}
