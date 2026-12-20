export interface PgHarness {
  host: string;
  port: number;
  /** Container superuser: used ONLY by harness code (global setup, per-file CREATE/DROP DATABASE). */
  superPassword: string;
  ownerPassword: string;
  appPassword: string;
  /** driftguard_auth (M2 spec §3.2): used only by auth-role test files. */
  authPassword: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    pgHarness: PgHarness;
  }
}
