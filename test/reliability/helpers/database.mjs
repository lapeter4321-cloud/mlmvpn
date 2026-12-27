import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

export const reliabilityMigrationsFolder = fileURLToPath(
  new URL('../../../drizzle', import.meta.url),
);

export async function startReliabilityDatabase() {
  const externalUrl = process.env.RELIABILITY_TEST_DATABASE_URL;
  if (externalUrl) {
    return { url: externalUrl, stop: async () => {} };
  }

  const container = await new PostgreSqlContainer('postgres:18.7')
    .withDatabase('mlmvpn')
    .withUsername('mlmvpn')
    .withPassword('mlmvpn')
    .start();
  return {
    url: container.getConnectionUri(),
    stop: async () => {
      await container.stop();
    },
  };
}

export async function migrateReliabilityDatabase(url) {
  const pool = new Pool({ connectionString: url });
  try {
    await migrate(drizzle(pool), { migrationsFolder: reliabilityMigrationsFolder });
  } finally {
    await pool.end();
  }
}

export async function truncateReliabilityTables(pool) {
  await pool.query(
    'TRUNCATE TABLE reliability_effects, reliability_requests RESTART IDENTITY CASCADE',
  );
}

export async function truncateOutboxTables(pool) {
  await pool.query(
    'TRUNCATE TABLE nest_outbox.messages, nest_outbox.dead_letters, nest_outbox.inbox RESTART IDENTITY',
  );
}
