import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { loadEnv } from '../config/env.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));
const logger = new Logger('DatabaseMigrate');

async function run(): Promise<void> {
  const env = loadEnv(process.env);
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    connectionTimeoutMillis: 10_000,
  });
  pool.on('error', (error) => {
    logger.error(`PostgreSQL pool error during migration: ${error.message}`, error.stack);
  });

  try {
    await migrate(drizzle(pool), { migrationsFolder });
    logger.log(`Database migrations applied from ${migrationsFolder}.`);
  } finally {
    await pool.end();
  }
}

try {
  await run();
} catch (error) {
  logger.error(
    'Database migration failed',
    error instanceof Error ? error.stack : String(error),
  );
  process.exitCode = 1;
}
