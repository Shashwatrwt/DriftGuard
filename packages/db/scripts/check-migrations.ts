import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Spec §7 CI gates 1 and 2:
 *  1. `drizzle-kit check`: the migration history is internally consistent.
 *  2. Re-running `generate` produces no diff: proves the Drizzle schema and the committed migrations agree
 *     (`check` alone does not). Any file `generate` creates here is removed again and the script fails.
 */
const root = fileURLToPath(new URL('..', import.meta.url));
const folder = `${root}drizzle`;
const kit = (...args: string[]): string =>
  execFileSync('pnpm', ['exec', 'drizzle-kit', ...args], { cwd: root, encoding: 'utf8' });

const snapshot = (): string[] => [...readdirSync(folder), ...readdirSync(`${folder}/meta`)].sort();

process.stdout.write(kit('check'));

const journalPath = `${folder}/meta/_journal.json`;
const journalBefore = readFileSync(journalPath, 'utf8');
const before = snapshot();
kit('generate', '--name=db_check_probe');
const created = snapshot().filter((f) => !before.includes(f));
if (created.length > 0) {
  for (const file of created) {
    for (const dir of [folder, `${folder}/meta`]) {
      if (existsSync(`${dir}/${file}`)) rmSync(`${dir}/${file}`);
    }
  }
  writeFileSync(journalPath, journalBefore); // generate also appended to the journal
  process.stderr.write(
    `db:check FAILED: schema and migrations disagree (generate wanted to create ${created.join(', ')}).\n`,
  );
  process.exit(1);
}
process.stdout.write('db:check ok: history consistent, generate produces no diff\n');
