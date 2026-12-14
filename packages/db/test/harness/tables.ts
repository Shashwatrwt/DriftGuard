/** The nine M1 tables, in dependency order. A new table must be added here (meta-tests enforce it). */
export const TABLES = [
  'orgs',
  'projects',
  'datasets',
  'cases',
  'agents',
  'agent_versions',
  'runs',
  'run_attempts',
  'results',
] as const;

export type TableName = (typeof TABLES)[number];
