import { bootstrap } from './bootstrap.js';

const adminUrl = process.env.DATABASE_MIGRATE_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (adminUrl === undefined || adminUrl === '' || appPassword === undefined || appPassword === '') {
  process.stderr.write(
    'db:bootstrap needs DATABASE_MIGRATE_URL and APP_DB_PASSWORD (see .env.example)\n',
  );
  process.exit(1);
}

await bootstrap({
  adminUrl,
  appPassword,
  migratingRole: decodeURIComponent(new URL(adminUrl).username),
});
process.stdout.write('db:bootstrap done\n');
