import 'reflect-metadata';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { BillingAdjustmentService } from '../../dist/billing/billing-adjustment.service.js';
import { BillingRepository } from '../../dist/billing/billing.repository.js';
import { PaidPeriodService } from '../../dist/billing/paid-period.service.js';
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
const T0 = new Date('2027-01-01T00:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

describe('refunds and chargebacks — M3-05', () => {
  let database;
  let dbService;
  let usersRepository;
  let billing;
  let periods;
  let adjustments;
  let referralRecalculations;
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
    referralRecalculations = [];
    const referralStub = {
      recalculateForFundingChange: async (accountId) => {
        referralRecalculations.push(accountId);
      },
    };
    periods = new PaidPeriodService(dbService, billing, referralStub);
    adjustments = new BillingAdjustmentService(
      dbService,
      billing,
      referralStub,
    );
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
    referralRecalculations.length = 0;
  });

  async function account(email) {
    return usersRepository.createEmailUser(email);
  }

  async function paidPeriod(email) {
    const user = await account(email);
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
    const result = await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: intent.paymentIntent.id,
      amountMinor: 1000,
      currency: 'RUB',
      paidAt: T0,
    });
    referralRecalculations.length = 0;
    return {
      user,
      intent: intent.paymentIntent,
      payment: result.payment,
      period: result.period,
    };
  }

  function refund(intent, overrides = {}) {
    return {
      provider: 'lava',
      providerPaymentIntentId: intent.providerPaymentIntentId,
      providerEventId: `refund-${randomUUID()}`,
      type: 'FULL',
      occurredAt: new Date(T0.getTime() - DAY_MS),
      ...overrides,
    };
  }

  test('full refund before period start cancels the period, records the event and recalculates Q', async () => {
    const payment = await paidPeriod('adjust-refund-before@example.test');
    const result = await adjustments.applyRefundEvent(refund(payment.intent));
    expect(result.cancelled).toBe(true);
    expect(result.period.status).toBe('cancelled');
    expect(result.period.cancelledAt.toISOString()).toBe(
      new Date(T0.getTime() - DAY_MS).toISOString(),
    );
    expect(result.event.type).toBe('refund_succeeded');
    expect(referralRecalculations).toEqual([payment.user.id]);
    expect(await count('billing_financial_events')).toBe(2);
  });

  test('full refund after period start is rejected without changing the period', async () => {
    const payment = await paidPeriod('adjust-refund-after@example.test');
    await expect(
      adjustments.applyRefundEvent(
        refund(payment.intent, { occurredAt: T0 }),
      ),
    ).rejects.toThrow(/before the paid period starts/);
    expect(await periodStatus(payment.period.id)).toBe('active');
    expect(await count('billing_financial_events')).toBe(1);
    expect(referralRecalculations).toEqual([]);
  });

  test('partial refund is rejected and records no refund event', async () => {
    const payment = await paidPeriod('adjust-refund-partial@example.test');
    await expect(
      adjustments.applyRefundEvent(refund(payment.intent, { type: 'PARTIAL' })),
    ).rejects.toThrow(/Partial refunds/);
    expect(await periodStatus(payment.period.id)).toBe('active');
    expect(await count('billing_financial_events')).toBe(1);
  });

  test('chargeback.initiated records the dispute without cancelling access or recalculating Q', async () => {
    const payment = await paidPeriod('adjust-chargeback-initiated@example.test');
    const result = await adjustments.applyChargebackEvent({
      provider: 'lava',
      providerPaymentIntentId: payment.intent.providerPaymentIntentId,
      providerEventId: `chargeback-${randomUUID()}`,
      stage: 'initiated',
      occurredAt: new Date(T0.getTime() + DAY_MS),
    });
    expect(result.cancelled).toBe(false);
    expect(result.period.status).toBe('active');
    expect(result.event.type).toBe('chargeback_initiated');
    expect(referralRecalculations).toEqual([]);
    expect(await periodStatus(payment.period.id)).toBe('active');
  });

  test('confirmed chargeback cancels a started period and recalculates Q', async () => {
    const payment = await paidPeriod('adjust-chargeback-confirmed@example.test');
    const result = await adjustments.applyChargebackEvent({
      provider: 'lava',
      providerPaymentIntentId: payment.intent.providerPaymentIntentId,
      providerEventId: `chargeback-${randomUUID()}`,
      stage: 'confirmed',
      occurredAt: new Date(T0.getTime() + DAY_MS),
    });
    expect(result.cancelled).toBe(true);
    expect(result.period.status).toBe('cancelled');
    expect(result.event.type).toBe('chargeback_confirmed');
    expect(await periodStatus(payment.period.id)).toBe('cancelled');
    expect(referralRecalculations).toEqual([payment.user.id]);
  });

  test('duplicate refund event is idempotent for the period and financial event', async () => {
    const payment = await paidPeriod('adjust-refund-idempotent@example.test');
    const input = refund(payment.intent);
    const first = await adjustments.applyRefundEvent(input);
    const second = await adjustments.applyRefundEvent(input);
    expect(first.cancelled).toBe(true);
    expect(second.cancelled).toBe(false);
    expect(second.event.id).toBe(first.event.id);
    expect(await count('billing_financial_events')).toBe(2);
  });

  async function count(table) {
    const result = await dbService.pool.query(
      `SELECT count(*)::int AS count FROM ${table}`,
    );
    return result.rows[0].count;
  }

  async function periodStatus(periodId) {
    const result = await dbService.pool.query(
      'SELECT status FROM billing_paid_periods WHERE id = $1',
      [periodId],
    );
    return result.rows[0].status;
  }
});
