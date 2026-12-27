import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';

export const authMigrationsFolder = fileURLToPath(
  new URL('../../../drizzle', import.meta.url),
);

export async function startAuthDatabase() {
  const externalUrl = process.env.AUTH_TEST_DATABASE_URL;
  if (externalUrl) {
    return {
      url: externalUrl,
      stop: async () => {},
      external: true,
    };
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
    external: false,
  };
}

export async function migrateAuthDatabase(url) {
  const pool = new Pool({ connectionString: url });
  try {
    await migrate(drizzle(pool), { migrationsFolder: authMigrationsFolder });
  } finally {
    await pool.end();
  }
}

export async function truncateAuthTables(pool) {
  await pool.query(
    'TRUNCATE TABLE pending_referrals, referral_history, referral_edges, oidc_logins, magic_link_codes, magic_links, sessions, external_identities, users RESTART IDENTITY CASCADE',
  );
}
