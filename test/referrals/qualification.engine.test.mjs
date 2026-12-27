import 'reflect-metadata';
import process from 'node:process';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { DatabaseService } from '../../dist/db/database.service.js';
import { QualificationEngine } from '../../dist/referrals/qualification.engine.js';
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

class FakeFundingFactPort {
  constructor() {
    this.paid = new Set();
  }

  setPaid(accountId, paid) {
    if (paid) {
      this.paid.add(accountId);
    } else {
      this.paid.delete(accountId);
    }
  }

  async hasActivePaidPeriod(accountId) {
    return this.paid.has(accountId);
  }
}

describe('qualification engine — M2-03', () => {
  let database;
  let dbService;
  let usersRepository;
  let referrals;
  let funding;
  let engine;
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
    funding = new FakeFundingFactPort();
    engine = new QualificationEngine(dbService, referrals, funding);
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
    funding.paid.clear();
  });

  async function user(email) {
    return usersRepository.createEmailUser(email);
  }

  async function qualification(accountId) {
    const result = await dbService.pool.query(
      `SELECT qualified, reason, paid_active, qualified_direct_referrals, evaluated_at
         FROM account_qualification
        WHERE account_id = $1`,
      [accountId],
    );
    return result.rows[0];
  }

  async function history(accountId) {
    const result = await dbService.pool.query(
      `SELECT qualified, reason, paid_active, qualified_direct_referrals
         FROM qualification_history
        WHERE account_id = $1
        ORDER BY evaluated_at, created_at`,
      [accountId],
    );
    return result.rows;
  }

  test('own paid period qualifies an active account and clearing it unqualifies it', async () => {
    const account = await user('qualification-paid@example.test');
    funding.setPaid(account.id, true);

    await expect(engine.recalculate(account.id)).resolves.toEqual({
      changed: true,
      evaluatedAccountIds: [account.id],
    });
    expect(await qualification(account.id)).toMatchObject({
      qualified: true,
      reason: 'paid_period',
      paid_active: true,
      qualified_direct_referrals: 0,
    });
    expect(await history(account.id)).toEqual([
      expect.objectContaining({
        qualified: true,
        reason: 'paid_period',
        paid_active: true,
        qualified_direct_referrals: 0,
      }),
    ]);

    funding.setPaid(account.id, false);
    await expect(engine.recalculate(account.id)).resolves.toEqual({
      changed: true,
      evaluatedAccountIds: [account.id],
    });
    expect(await qualification(account.id)).toMatchObject({
      qualified: false,
      reason: 'no_qualified_basis',
      paid_active: false,
    });
    expect(await history(account.id)).toHaveLength(2);
  });

  test('three qualified direct referrals qualify a parent, two do not', async () => {
    const parent = await user('threshold-parent@example.test');
    const children = [];
    for (let index = 0; index < 3; index += 1) {
      const child = await user(`threshold-child-${index}@example.test`);
      await referrals.setParent(child.id, parent.id);
      children.push(child);
    }

    funding.setPaid(children[0].id, true);
    await engine.recalculate(children[0].id);
    funding.setPaid(children[1].id, true);
    await engine.recalculate(children[1].id);
    expect(await qualification(parent.id)).toMatchObject({
      qualified: false,
      reason: 'no_qualified_basis',
      qualified_direct_referrals: 2,
    });

    funding.setPaid(children[2].id, true);
    await engine.recalculate(children[2].id);
    expect(await qualification(parent.id)).toMatchObject({
      qualified: true,
      reason: 'qualified_referrals',
      paid_active: false,
      qualified_direct_referrals: 3,
    });
    expect((await history(parent.id)).map((row) => row.qualified)).toEqual([
      false,
      false,
      true,
    ]);
  });

  test('an unqualified intermediate node stops qualification transfer upward', async () => {
    const grandparent = await user('branch-grandparent@example.test');
    const intermediate = await user('branch-intermediate@example.test');
    const leaf = await user('branch-leaf@example.test');
    await referrals.setParent(intermediate.id, grandparent.id);
    await referrals.setParent(leaf.id, intermediate.id);
    funding.setPaid(leaf.id, true);

    await engine.recalculate(leaf.id);
    await engine.recalculate(intermediate.id);
    await engine.recalculate(grandparent.id);

    expect(await qualification(leaf.id)).toMatchObject({ qualified: true });
    expect(await qualification(intermediate.id)).toMatchObject({
      qualified: false,
      qualified_direct_referrals: 1,
    });
    expect(await qualification(grandparent.id)).toMatchObject({
      qualified: false,
      qualified_direct_referrals: 0,
    });
  });

  test('upward recalculation stops when the next parent qualification is unchanged', async () => {
    const top = await user('stop-top@example.test');
    const middle = await user('stop-middle@example.test');
    const bottom = await user('stop-bottom@example.test');
    await referrals.setParent(middle.id, top.id);
    await referrals.setParent(bottom.id, middle.id);
    funding.setPaid(top.id, true);

    await engine.recalculate(top.id);
    await engine.recalculate(middle.id);
    await engine.recalculate(bottom.id);
    expect(await history(top.id)).toHaveLength(1);
    expect(await history(middle.id)).toHaveLength(1);
    expect(await history(bottom.id)).toHaveLength(1);

    funding.setPaid(bottom.id, true);
    await engine.recalculate(bottom.id);

    expect(await history(bottom.id)).toHaveLength(2);
    expect(await history(middle.id)).toHaveLength(2);
    expect(await history(top.id)).toHaveLength(1);
  });

  test('a deleted node has no qualification row and stops counting for its parent', async () => {
    const parent = await user('deleted-parent@example.test');
    const children = [];
    for (let index = 0; index < 3; index += 1) {
      const child = await user(`deleted-child-${index}@example.test`);
      await referrals.setParent(child.id, parent.id);
      funding.setPaid(child.id, true);
      await engine.recalculate(child.id);
      children.push(child);
    }
    expect(await qualification(parent.id)).toMatchObject({
      qualified: true,
      qualified_direct_referrals: 3,
    });

    await dbService.pool.query(
      "UPDATE users SET status = 'deleted' WHERE id = $1",
      [children[0].id],
    );
    await engine.recalculate(children[0].id);

    expect(await qualification(children[0].id)).toBeUndefined();
    expect((await history(children[0].id)).at(-1)).toMatchObject({
      qualified: false,
      reason: 'inactive',
    });
    expect(await qualification(parent.id)).toMatchObject({
      qualified: false,
      reason: 'no_qualified_basis',
      qualified_direct_referrals: 2,
    });
  });

  test('removing a node makes direct referrals roots and preserves their qualification', async () => {
    const parent = await user('roots-parent@example.test');
    const children = [];
    for (let index = 0; index < 3; index += 1) {
      const child = await user(`roots-child-${index}@example.test`);
      await referrals.setParent(child.id, parent.id);
      funding.setPaid(child.id, true);
      await engine.recalculate(child.id);
      children.push(child);
    }
    expect(await qualification(parent.id)).toMatchObject({ qualified: true });

    await referrals.removeAccount(parent.id);
    await dbService.pool.query(
      "UPDATE users SET status = 'deleted' WHERE id = $1",
      [parent.id],
    );
    await engine.recalculate(parent.id);

    expect(await qualification(parent.id)).toBeUndefined();
    for (const child of children) {
      const edge = await dbService.pool.query(
        'SELECT parent_id FROM referral_edges WHERE account_id = $1',
        [child.id],
      );
      expect(edge.rows[0].parent_id).toBeNull();
      await engine.recalculate(child.id);
      expect(await qualification(child.id)).toMatchObject({ qualified: true });
    }
  });

  test('a seeded forest matches the recursive qualification formula', async () => {
    const nodes = [];
    for (let index = 0; index < 8; index += 1) {
      nodes.push(await user(`property-qualification-${index}@example.test`));
    }
    const children = new Map(nodes.map((node) => [node.id, []]));
    let seed = 20261228;
    const next = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x80000000;
    };

    for (let index = 1; index < nodes.length; index += 1) {
      if (next() < 0.75) {
        const parentIndex = Math.floor(next() * index);
        await referrals.setParent(nodes[index].id, nodes[parentIndex].id);
        children.get(nodes[parentIndex].id).push(nodes[index].id);
      }
    }
    for (let index = 0; index < nodes.length; index += 1) {
      const paid = next() < 0.25;
      funding.setPaid(nodes[index].id, paid);
    }

    for (let index = nodes.length - 1; index >= 0; index -= 1) {
      await engine.recalculate(nodes[index].id);
    }

    const expected = new Map();
    const isQualified = (accountId) => {
      if (expected.has(accountId)) {
        return expected.get(accountId);
      }
      const ownPaid = funding.paid.has(accountId);
      const qualifiedChildren = children
        .get(accountId)
        .filter((childId) => isQualified(childId)).length;
      const result = ownPaid || qualifiedChildren >= 3;
      expected.set(accountId, result);
      return result;
    };

    for (const node of nodes) {
      expect((await qualification(node.id))?.qualified).toBe(isQualified(node.id));
    }
  });
});
