import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Logger } from '@nestjs/common';
import { PostgresOutboxStore, fromDrizzle } from '@nestjs/outbox/postgres';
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
    const db = drizzle(pool);
    await migrate(db, { migrationsFolder });
    const outbox = new PostgresOutboxStore({ executor: fromDrizzle(db) });
    const outboxVersions = await outbox.migrate();
    logger.log(
      outboxVersions.length > 0
        ? `Database migrations applied from ${migrationsFolder}; outbox schema applied versions: ${outboxVersions.join(', ')}.`
        : `Database migrations applied from ${migrationsFolder}; outbox schema is current.`,
    );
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
