import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { fromDrizzle, PostgresOutboxStore } from '@nestjs/outbox/postgres';
import {
  outboxInboxStoreContract,
  outboxStoreContract,
} from '@nestjs/outbox/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import {
  migrateReliabilityDatabase,
  startReliabilityDatabase,
  truncateOutboxTables,
} from './helpers/database.mjs';

describe('PostgresOutboxStore — @nestjs/outbox contract', () => {
  let database;
  let pool;
  let db;

  beforeAll(async () => {
    database = await startReliabilityDatabase();
    await migrateReliabilityDatabase(database.url);
    pool = new Pool({ connectionString: database.url, max: 10 });
    db = drizzle(pool);
    await new PostgresOutboxStore({ executor: fromDrizzle(db) }).migrate();
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    await database?.stop();
  }, 120_000);

  const freshStore = async () => {
    await truncateOutboxTables(pool);
    return {
      store: new PostgresOutboxStore({ executor: fromDrizzle(db) }),
      transaction: (work) => db.transaction(work),
      notATransaction: db,
    };
  };

  for (const contractCase of outboxStoreContract(freshStore, {
    concurrent: true,
  })) {
    test(`outbox: ${contractCase.name}`, contractCase.run, 60_000);
  }

  for (const contractCase of outboxInboxStoreContract(freshStore, {
    concurrent: true,
  })) {
    test(`inbox: ${contractCase.name}`, contractCase.run, 60_000);
  }

  test('the package schema is at the version the installed package requires', async () => {
    const result = await pool.query(
      'SELECT max(version)::int AS version FROM nest_outbox.migrations',
    );
    expect(result.rows[0].version).toBe(PostgresOutboxStore.schemaVersion);
  });
});
