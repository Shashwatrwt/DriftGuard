import { bootstrap } from './bootstrap.js';

const adminUrl = process.env.DATABASE_MIGRATE_URL;
const appPassword = process.env.APP_DB_PASSWORD;
const authPassword = process.env.AUTH_DB_PASSWORD;
if (
  adminUrl === undefined ||
  adminUrl === '' ||
  appPassword === undefined ||
  appPassword === '' ||
  authPassword === undefined ||
  authPassword === ''
) {
  process.stderr.write(
    'db:bootstrap needs DATABASE_MIGRATE_URL, APP_DB_PASSWORD and AUTH_DB_PASSWORD (see .env.example)\n',
  );
  process.exit(1);
}

await bootstrap({
  adminUrl,
  appPassword,
  authPassword,
  migratingRole: decodeURIComponent(new URL(adminUrl).username),
});
process.stdout.write('db:bootstrap done\n');
