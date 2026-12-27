import 'reflect-metadata';
import process from 'node:process';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { DatabaseService } from '../../dist/db/database.service.js';
import { UsersRepository } from '../../dist/users/users.repository.js';
import {
  migrateAuthDatabase,
  startAuthDatabase,
  truncateAuthTables,
} from '../auth/helpers/database.mjs';

const TEST_ENV = {
  NODE_ENV: 'test',
  AUTH_SECRET: '0123456789abcdef0123456789abcdef',
  VALKEY_URL: 'redis://127.0.0.1:6380',
};

describe('users repository — M1-01 account model', () => {
  let database;
  let dbService;
  let repository;
  let previousEnv;

  beforeAll(async () => {
    database = await startAuthDatabase();
    await migrateAuthDatabase(database.url);
    previousEnv = {};
    const env = { ...TEST_ENV, DATABASE_URL: database.url };
    for (const [key, value] of Object.entries(env)) {
      previousEnv[key] = process.env[key];
      process.env[key] = value;
    }
    dbService = new DatabaseService();
    repository = new UsersRepository(dbService);
  }, 180_000);

  afterAll(async () => {
    await dbService?.onModuleDestroy();
    if (previousEnv) {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
    await database?.stop();
  }, 120_000);

  beforeEach(async () => {
    await truncateAuthTables(dbService.pool);
  });

  test('new accounts have no billing email until one is set explicitly', async () => {
    const user = await repository.createEmailUser('login@example.test');
    expect(user.verifiedLoginEmail).toBe('login@example.test');
    expect(user.billingEmail).toBeNull();
    expect(user.status).toBe('active');

    const updated = await repository.setBillingEmail(
      user.id,
      '  Billing@Example.test ',
    );
    expect(updated.billingEmail).toBe('billing@example.test');
    expect((await repository.findById(user.id))?.billingEmail).toBe(
      'billing@example.test',
    );
  });

  test('billing email is non-unique and never becomes a login key', async () => {
    const first = await repository.createEmailUser('first@example.test');
    await repository.setBillingEmail(first.id, 'shared@example.test');

    const second = await repository.createEmailUser('second@example.test');
    await repository.setBillingEmail(second.id, 'shared@example.test');

    const sharedAsLogin = await repository.createEmailUser('shared@example.test');
    expect(sharedAsLogin.verifiedLoginEmail).toBe('shared@example.test');

    expect(
      (await repository.findByVerifiedLoginEmail('shared@example.test'))?.id,
    ).toBe(sharedAsLogin.id);
    expect(
      (await repository.findByVerifiedLoginEmail('first@example.test'))?.id,
    ).toBe(first.id);
  });

  test('verified login email remains normalized and unique', async () => {
    const first = await repository.createEmailUser('Duplicate@Example.test');
    const second = await repository.createEmailUser(
      '  duplicate@example.test ',
    );
    expect(second.id).toBe(first.id);

    const count = await dbService.pool.query(
      "SELECT count(*)::int AS count FROM users WHERE verified_login_email = 'duplicate@example.test'",
    );
    expect(count.rows[0].count).toBe(1);
  });

  test('billing email can be cleared and refuses a missing account', async () => {
    const user = await repository.createEmailUser('clear@example.test');
    await repository.setBillingEmail(user.id, 'clear-billing@example.test');
    const cleared = await repository.setBillingEmail(user.id, null);
    expect(cleared.billingEmail).toBeNull();

    await expect(
      repository.setBillingEmail(
        '00000000-0000-4000-8000-000000000000',
        'missing@example.test',
      ),
    ).rejects.toThrow('User not found');
  });

  test('database enforces only active and deleted account states', async () => {
    const user = await repository.createEmailUser('state@example.test');
    await expect(
      dbService.pool.query(
        "UPDATE users SET status = 'blocked' WHERE id = $1",
        [user.id],
      ),
    ).rejects.toThrow(/users_status_check/);

    expect((await repository.findById(user.id))?.status).toBe('active');
  });
});
