import { afterAll, beforeAll, describe, test } from '@jest/globals';
import { AuthenticationStorage } from '@nestjs/authentication';
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from '../../dist/auth/schema.js';
import { DrizzleAuthenticationStore } from '../../dist/auth/drizzle-authentication.store.js';
import {
  migrateAuthDatabase,
  startAuthDatabase,
  truncateAuthTables,
} from './helpers/database.mjs';

class CappedStore extends DrizzleAuthenticationStore {
  maxPending = 3;
}

describe('DrizzleAuthenticationStore — @nestjs/authentication store contract', () => {
  let database;
  let pool;
  let db;

  beforeAll(async () => {
    database = await startAuthDatabase();
    await migrateAuthDatabase(database.url);
    pool = new Pool({ connectionString: database.url, max: 10 });
    db = drizzle(pool, { schema });
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    await database?.stop();
  }, 120_000);

  const emptyStore = async () => {
    await truncateAuthTables(pool);
    const store = new CappedStore({ db }, new AuthenticationStorage());
    return {
      sessions: store,
      magicLinks: store,
      magicLinkCodes: store,
      oidcStates: store,
    };
  };

  for (const contractCase of authenticationStoreContract(emptyStore, {
    contracts: ['sessions', 'magicLinks', 'magicLinkCodes', 'oidcStates'],
    concurrent: true,
    maxPending: 3,
  })) {
    test(contractCase.name, contractCase.run, 60_000);
  }
});
