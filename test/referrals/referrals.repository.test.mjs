import 'reflect-metadata';
import process from 'node:process';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { DatabaseService } from '../../dist/db/database.service.js';
import { ReferralRepository } from '../../dist/referrals/referrals.repository.js';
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

describe('referral forest — M2-01', () => {
  let database;
  let dbService;
  let usersRepository;
  let referrals;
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
    usersRepository = new UsersRepository(dbService);
    referrals = new ReferralRepository(dbService);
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

  async function user(email) {
    return usersRepository.createEmailUser(email);
  }

  async function edges() {
    const result = await dbService.pool.query(
      'SELECT account_id, parent_id FROM referral_edges',
    );
    return result.rows;
  }

  async function history(accountId) {
    const result = await dbService.pool.query(
      `SELECT account_id, previous_parent_id, new_parent_id, action
         FROM referral_history
        WHERE account_id = $1
        ORDER BY created_at, action`,
      [accountId],
    );
    return result.rows;
  }

  async function expectNoCycles(pool) {
    const result = await pool.query(
      'SELECT account_id, parent_id FROM referral_edges',
    );
    const parents = new Map(
      result.rows.map((row) => [row.account_id, row.parent_id]),
    );
    for (const start of parents.keys()) {
      const seen = new Set();
      let current = start;
      while (current) {
        if (seen.has(current)) {
          throw new Error(`Referral cycle detected at ${current}`);
        }
        seen.add(current);
        current = parents.get(current) ?? null;
      }
    }
  }

  test('attach stores one parent and appends attach history', async () => {
    const parent = await user('attach-parent@example.test');
    const child = await user('attach-child@example.test');

    await expect(referrals.setParent(child.id, parent.id)).resolves.toEqual({
      changed: true,
      previousParentId: null,
    });
    expect(await edges()).toEqual([
      expect.objectContaining({ account_id: child.id, parent_id: parent.id }),
    ]);
    expect(await history(child.id)).toEqual([
      expect.objectContaining({
        action: 'attach',
        previous_parent_id: null,
        new_parent_id: parent.id,
      }),
    ]);

    await expect(referrals.setParent(child.id, parent.id)).resolves.toEqual({
      changed: false,
      previousParentId: parent.id,
    });
    expect(await history(child.id)).toHaveLength(1);
  });

  test('self and descendant parents are rejected without changing edges', async () => {
    const a = await user('cycle-a@example.test');
    const b = await user('cycle-b@example.test');
    const c = await user('cycle-c@example.test');
    await referrals.setParent(a.id, b.id);
    await referrals.setParent(b.id, c.id);

    await expect(referrals.setParent(a.id, a.id)).rejects.toThrow('own parent');
    await expect(referrals.setParent(c.id, a.id)).rejects.toThrow('cycle');
    expect(await edges()).toHaveLength(2);
    await expectNoCycles(dbService.pool);
  });

  test('reparent moves the subtree and keeps old/new history', async () => {
    const oldParent = await user('reparent-old@example.test');
    const newParent = await user('reparent-new@example.test');
    const account = await user('reparent-account@example.test');
    const child = await user('reparent-child@example.test');
    const grandchild = await user('reparent-grandchild@example.test');
    await referrals.setParent(account.id, oldParent.id);
    await referrals.setParent(child.id, account.id);
    await referrals.setParent(grandchild.id, child.id);

    await expect(
      referrals.setParent(account.id, newParent.id),
    ).resolves.toEqual({
      changed: true,
      previousParentId: oldParent.id,
    });

    const byAccount = new Map(
      (await edges()).map((row) => [row.account_id, row.parent_id]),
    );
    expect(byAccount.get(account.id)).toBe(newParent.id);
    expect(byAccount.get(child.id)).toBe(account.id);
    expect(byAccount.get(grandchild.id)).toBe(child.id);
    expect(byAccount.has(oldParent.id)).toBe(false);
    expect(await history(account.id)).toEqual([
      expect.objectContaining({
        action: 'attach',
        previous_parent_id: null,
        new_parent_id: oldParent.id,
      }),
      expect.objectContaining({
        action: 'reparent',
        previous_parent_id: oldParent.id,
        new_parent_id: newParent.id,
      }),
    ]);
    await expectNoCycles(dbService.pool);
  });

  test('removeAccount deletes the node, roots direct children and preserves subtrees', async () => {
    const parent = await user('remove-parent@example.test');
    const childOne = await user('remove-child-one@example.test');
    const childTwo = await user('remove-child-two@example.test');
    const grandchild = await user('remove-grandchild@example.test');
    await referrals.setParent(childOne.id, parent.id);
    await referrals.setParent(childTwo.id, parent.id);
    await referrals.setParent(grandchild.id, childOne.id);

    await referrals.removeAccount(parent.id);

    const byAccount = new Map(
      (await edges()).map((row) => [row.account_id, row.parent_id]),
    );
    expect(byAccount.has(parent.id)).toBe(false);
    expect(byAccount.get(childOne.id)).toBeNull();
    expect(byAccount.get(childTwo.id)).toBeNull();
    expect(byAccount.get(grandchild.id)).toBe(childOne.id);
    expect(await history(parent.id)).toEqual([
      expect.objectContaining({
        action: 'account_deleted',
        new_parent_id: null,
      }),
    ]);
    expect(await history(childOne.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'detach',
          previous_parent_id: parent.id,
          new_parent_id: null,
        }),
      ]),
    );
    await expectNoCycles(dbService.pool);
  });

  test('concurrent opposite reparents cannot create a cycle', async () => {
    const a = await user('race-a@example.test');
    const b = await user('race-b@example.test');

    const results = await Promise.allSettled([
      referrals.setParent(a.id, b.id),
      referrals.setParent(b.id, a.id),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(await edges()).toHaveLength(1);
    await expectNoCycles(dbService.pool);
  });

  test('random attach/reparent sequence keeps the forest acyclic', async () => {
    const nodes = [];
    for (let index = 0; index < 7; index += 1) {
      nodes.push(await user(`property-${index}@example.test`));
    }
    let seed = 20261227;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x80000000;
    };

    for (let step = 0; step < 35; step += 1) {
      const account = nodes[Math.floor(next() * nodes.length)];
      const parent = nodes[Math.floor(next() * nodes.length)];
      await referrals.setParent(account.id, parent.id).catch(() => {});
      await expectNoCycles(dbService.pool);
    }
  });
});
