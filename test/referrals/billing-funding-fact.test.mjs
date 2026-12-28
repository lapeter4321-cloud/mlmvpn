import 'reflect-metadata';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { BillingAdjustmentService } from '../../dist/billing/billing-adjustment.service.js';
import { BillingRepository } from '../../dist/billing/billing.repository.js';
import { PaidPeriodService } from '../../dist/billing/paid-period.service.js';
import { DatabaseService } from '../../dist/db/database.service.js';
import { BillingFundingFactPort } from '../../dist/referrals/billing-funding-fact.port.js';
import { QualificationEngine } from '../../dist/referrals/qualification.engine.js';
import { ReferralRepository } from '../../dist/referrals/referrals.repository.js';
import { ReferralService } from '../../dist/referrals/referrals.service.js';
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
const DAY_MS = 24 * 60 * 60 * 1000;

describe('real FundingFactPort and qualification — M3-05', () => {
  let database;
  let dbService;
  let usersRepository;
  let billing;
  let funding;
  let referrals;
  let periods;
  let adjustments;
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
    billing = new BillingRepository(dbService);
    funding = new BillingFundingFactPort(dbService);
    const referralRepository = new ReferralRepository(dbService);
    const engine = new QualificationEngine(
      dbService,
      referralRepository,
      funding,
    );
    referrals = new ReferralService(dbService, referralRepository, engine);
    periods = new PaidPeriodService(dbService, billing, referrals);
    adjustments = new BillingAdjustmentService(dbService, billing, referrals);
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

  test('paid period is a paid basis only inside [start,end), and a confirmed chargeback removes it', async () => {
    const start = new Date(Date.now() - DAY_MS);
    const end = new Date(start.getTime() + 30 * DAY_MS);
    const user = await usersRepository.createEmailUser(
      'funding-real@example.test',
    );
    const intent = await billing.createPaymentIntent({
      accountId: user.id,
      provider: 'lava',
      idempotencyKey: `idem-${randomUUID()}`,
      providerPaymentIntentId: `lava-${randomUUID()}`,
      amountMinor: 1000,
      currency: 'RUB',
      type: 'one_time',
      status: 'pending',
    });
    await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: intent.paymentIntent.id,
      amountMinor: 1000,
      currency: 'RUB',
      paidAt: start,
    });

    expect(await funding.hasActivePaidPeriod(user.id, start)).toBe(true);
    expect(await funding.hasActivePaidPeriod(user.id, new Date())).toBe(true);
    expect(await funding.hasActivePaidPeriod(user.id, end)).toBe(false);
    expect(
      await funding.hasActivePaidPeriod(
        user.id,
        new Date(start.getTime() - 1),
      ),
    ).toBe(false);

    let q = await qualification(user.id);
    expect(q).toMatchObject({
      qualified: true,
      reason: 'paid_period',
      paid_active: true,
    });

    await dbService.pool.query('DELETE FROM account_qualification');
    expect(await referrals.backfillQualifications()).toBeGreaterThanOrEqual(1);
    q = await qualification(user.id);
    expect(q).toMatchObject({
      qualified: true,
      reason: 'paid_period',
      paid_active: true,
    });

    await adjustments.applyChargebackEvent({
      provider: 'lava',
      providerPaymentIntentId: intent.paymentIntent.providerPaymentIntentId,
      providerEventId: `chargeback-${randomUUID()}`,
      stage: 'confirmed',
      occurredAt: new Date(),
    });
    expect(await funding.hasActivePaidPeriod(user.id, new Date())).toBe(false);
    q = await qualification(user.id);
    expect(q).toMatchObject({
      qualified: false,
      reason: 'no_qualified_basis',
      paid_active: false,
    });
  });

  async function qualification(accountId) {
    const result = await dbService.pool.query(
      'SELECT qualified, reason, paid_active FROM account_qualification WHERE account_id = $1',
      [accountId],
    );
    return result.rows[0] ?? null;
  }
});
