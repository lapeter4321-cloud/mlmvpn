import fs from 'node:fs';
import process from 'node:process';

const migrationsDir = 'drizzle';

if (!fs.existsSync(migrationsDir)) {
  process.stdout.write('No migrations directory yet (M0-02 skeleton); migration check is wired in M0-03.\n');
  process.exit(0);
}

process.stdout.write('Migrations directory exists; the real Drizzle migration check is enabled in M0-03.\n');
process.exit(0);
