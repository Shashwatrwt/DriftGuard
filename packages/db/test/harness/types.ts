export interface PgHarness {
  host: string;
  port: number;
  /** Container superuser: used ONLY by harness code (global setup, per-file CREATE/DROP DATABASE). */
  superPassword: string;
  ownerPassword: string;
  appPassword: string;
}

declare module 'vitest' {
  export interface ProvidedContext {
    pgHarness: PgHarness;
  }
}
