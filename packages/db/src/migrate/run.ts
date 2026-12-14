import { runMigrations } from './migrate.js';

const url = process.env.DATABASE_MIGRATE_URL;
if (url === undefined || url === '') {
  process.stderr.write('db:migrate needs DATABASE_MIGRATE_URL (see .env.example)\n');
  process.exit(1);
}

await runMigrations(url);
process.stdout.write('db:migrate done\n');
