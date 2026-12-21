// The ONLY entry point of @driftguard/auth, and the only package that imports Better Auth. Apps get the
// Principal (identity, no role), a Node handler to mount, and the header name the API must overwrite.
export { createAuth } from './create-auth.js';
export type { Auth, AuthInstance } from './create-auth.js';
export { CLIENT_IP_HEADER, MODEL_NAMES } from './options.js';
export type { AuthConfig, AuthLogLevel, VerificationEmail } from './options.js';
export { scrubLogText } from './logger.js';
