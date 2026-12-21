import { appendFileSync } from 'node:fs';

/**
 * Probe observations (M2 spec §0, `docs/results/m2a2-probes.md`). When `PROBE_LOG` names a file, each probe
 * appends one line `<probe> <json>` to it. The results document quotes that file, so an entry there is
 * something a command printed, never something derived from reading the code. Without the variable this is
 * a no-op and the tests still assert their requirement.
 */
export function recordProbe(probe: string, observation: unknown): void {
  const file = process.env.PROBE_LOG;
  if (file === undefined || file === '') return;
  appendFileSync(file, `${probe} ${JSON.stringify(observation)}\n`);
}
