import 'reflect-metadata';
import process from 'node:process';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { BillingRepository } from '../../dist/billing/billing.repository.js';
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

const PAID_AT = new Date('2026-12-28T10:00:00.000Z');
const RENEWAL_AT = new Date('2026-12-28T11:00:00.000Z');

describe('billing ledger — M3-01', () => {
  let database;
  let dbService;
  let usersRepository;
  let billing;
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

  async function account(email) {
    return usersRepository.createEmailUser(email);
  }

  async function count(table) {
    const result = await dbService.pool.query(
      `SELECT count(*)::int AS count FROM ${table}`,
    );
    return result.rows[0].count;
  }

  async function paymentIntent(accountId, overrides = {}) {
    return billing.createPaymentIntent({
      accountId,
      provider: 'lava',
      idempotencyKey: 'intent-1',
      amountMinor: 10000,
      currency: 'RUB',
      type: 'one_time',
      offerId: 'offer-1',
      providerPaymentIntentId: 'lava-intent-1',
      status: 'pending',
      paymentUrl: 'https://pay.example.test/lava-intent-1',
      ...overrides,
    });
  }

  test('payment intent is idempotent by key and provider id; money and provider id are preserved', async () => {
    const user = await account('billing-intent@example.test');
    const first = await paymentIntent(user.id);
    expect(first.created).toBe(true);
    expect(first.paymentIntent).toMatchObject({
      accountId: user.id,
      provider: 'lava',
      providerPaymentIntentId: 'lava-intent-1',
      amountMinor: 10000,
      currency: 'RUB',
      status: 'pending',
    });

    const repeatedKey = await paymentIntent(user.id, {
      amountMinor: 1,
      currency: 'USD',
      providerPaymentIntentId: 'other-intent',
      status: 'completed',
    });
    expect(repeatedKey.created).toBe(false);
    expect(repeatedKey.paymentIntent.id).toBe(first.paymentIntent.id);
    expect(repeatedKey.paymentIntent.amountMinor).toBe(10000);
    expect(repeatedKey.paymentIntent.currency).toBe('RUB');
    expect(repeatedKey.paymentIntent.status).toBe('pending');
    expect(repeatedKey.paymentIntent.providerPaymentIntentId).toBe(
      'lava-intent-1',
    );

    const repeatedProvider = await paymentIntent(user.id, {
      idempotencyKey: 'intent-2',
    });
    expect(repeatedProvider.created).toBe(false);
    expect(repeatedProvider.paymentIntent.id).toBe(first.paymentIntent.id);
    expect(await count('billing_payment_intents')).toBe(1);
  });

  test('a successful payment is idempotent by payment intent and is never overwritten', async () => {
    const user = await account('billing-payment@example.test');
    const intent = await paymentIntent(user.id);

    const first = await billing.recordPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: intent.paymentIntent.id,
      amountMinor: 10000,
      currency: 'RUB',
      paidAt: PAID_AT,
    });
    expect(first.created).toBe(true);

    const repeated = await billing.recordPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: intent.paymentIntent.id,
      amountMinor: 1,
      currency: 'USD',
      paidAt: new Date('2027-01-01T00:00:00.000Z'),
    });
    expect(repeated.created).toBe(false);
    expect(repeated.payment.id).toBe(first.payment.id);
    expect(repeated.payment.amountMinor).toBe(10000);
    expect(repeated.payment.currency).toBe('RUB');
    expect(repeated.payment.paidAt.toISOString()).toBe(PAID_AT.toISOString());
    expect(await count('billing_payments')).toBe(1);
  });

  test('a renewal id yields one payment and one paid period', async () => {
    const user = await account('billing-renewal@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-sub-1',
      status: 'active',
    });

    const renewal = await billing.upsertRenewal({
      accountId: user.id,
      provider: 'lava',
      providerRenewalId: 'lava-renewal-1',
      subscriptionId: subscription.id,
      status: 'succeeded',
      amountMinor: 15000,
      currency: 'RUB',
      attempts: 1,
      occurredAt: RENEWAL_AT,
    });
    const repeatedRenewal = await billing.upsertRenewal({
      accountId: user.id,
      provider: 'lava',
      providerRenewalId: 'lava-renewal-1',
      subscriptionId: subscription.id,
      status: 'succeeded',
      amountMinor: 15000,
      currency: 'RUB',
      attempts: 2,
      occurredAt: RENEWAL_AT,
    });
    expect(repeatedRenewal.id).toBe(renewal.id);
    expect(repeatedRenewal.attempts).toBe(2);
    expect(await count('billing_renewals')).toBe(1);

    const payment = await billing.recordPayment({
      accountId: user.id,
      provider: 'lava',
      renewalId: renewal.id,
      subscriptionId: subscription.id,
      amountMinor: 15000,
      currency: 'RUB',
      paidAt: PAID_AT,
    });
    const repeatedPayment = await billing.recordPayment({
      accountId: user.id,
      provider: 'lava',
      renewalId: renewal.id,
      subscriptionId: subscription.id,
      amountMinor: 1,
      currency: 'USD',
      paidAt: new Date('2027-01-01T00:00:00.000Z'),
    });
    expect(repeatedPayment.created).toBe(false);
    expect(repeatedPayment.payment.id).toBe(payment.payment.id);

    const periodStart = new Date('2027-01-01T00:00:00.000Z');
    const periodEnd = new Date('2027-01-31T00:00:00.000Z');
    const period = await billing.recordPaidPeriod({
      accountId: user.id,
      subscriptionId: subscription.id,
      renewalId: renewal.id,
      startAt: periodStart,
      endAt: periodEnd,
    });
    const repeatedPeriod = await billing.recordPaidPeriod({
      accountId: user.id,
      subscriptionId: subscription.id,
      renewalId: renewal.id,
      startAt: new Date('2030-01-01T00:00:00.000Z'),
      endAt: new Date('2030-01-31T00:00:00.000Z'),
    });
    expect(repeatedPeriod.created).toBe(false);
    expect(repeatedPeriod.period.id).toBe(period.period.id);
    expect(repeatedPeriod.period.startAt.toISOString()).toBe(
      periodStart.toISOString(),
    );
    expect(repeatedPeriod.period.endAt.toISOString()).toBe(periodEnd.toISOString());
    expect(await count('billing_payments')).toBe(1);
    expect(await count('billing_paid_periods')).toBe(1);
  });

  test('subscription identity is unique and mutable status is updated', async () => {
    const user = await account('billing-subscription@example.test');
    const first = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-sub-2',
      status: 'active',
    });
    const cancelled = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-sub-2',
      status: 'cancelled',
      accessEndsAt: new Date('2027-02-01T00:00:00.000Z'),
    });
    expect(cancelled.id).toBe(first.id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.accessEndsAt.toISOString()).toBe(
      '2027-02-01T00:00:00.000Z',
    );
    expect(await count('billing_subscriptions')).toBe(1);
  });

  test('financial events are append-only and deduplicated by dedupe key', async () => {
    const user = await account('billing-event@example.test');
    const intent = await paymentIntent(user.id);
    const payment = await billing.recordPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: intent.paymentIntent.id,
      amountMinor: 10000,
      currency: 'RUB',
      paidAt: PAID_AT,
    });

    const first = await billing.appendFinancialEvent({
      accountId: user.id,
      provider: 'lava',
      providerEventId: 'lava-event-1',
      dedupeKey: 'payment:lava-intent-1:succeeded',
      type: 'payment_succeeded',
      paymentId: payment.payment.id,
      paymentIntentId: intent.paymentIntent.id,
      amountMinor: 10000,
      currency: 'RUB',
      occurredAt: PAID_AT,
    });
    const repeated = await billing.appendFinancialEvent({
      accountId: user.id,
      provider: 'lava',
      providerEventId: 'lava-event-1',
      dedupeKey: 'payment:lava-intent-1:succeeded',
      type: 'payment_succeeded',
      paymentId: payment.payment.id,
      paymentIntentId: intent.paymentIntent.id,
      amountMinor: 1,
      currency: 'USD',
      occurredAt: new Date('2027-01-01T00:00:00.000Z'),
    });
    expect(first.created).toBe(true);
    expect(repeated.created).toBe(false);
    expect(repeated.event.id).toBe(first.event.id);
    expect(repeated.event.amountMinor).toBe(10000);
    expect(repeated.event.currency).toBe('RUB');
    expect(repeated.event.providerEventId).toBe('lava-event-1');

    const chargeback = await billing.appendFinancialEvent({
      accountId: user.id,
      provider: 'lava',
      dedupeKey: 'chargeback:lava-event-2:initiated',
      type: 'chargeback_initiated',
      paymentId: payment.payment.id,
      amountMinor: 10000,
      currency: 'RUB',
      occurredAt: new Date('2027-01-02T00:00:00.000Z'),
    });
    expect(chargeback.created).toBe(true);
    expect(await count('billing_financial_events')).toBe(2);
  });

  test('invalid sources and period boundaries are rejected by the ledger', async () => {
    const user = await account('billing-invalid@example.test');
    const intent = await paymentIntent(user.id);
    const payment = await billing.recordPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: intent.paymentIntent.id,
      amountMinor: 10000,
      currency: 'RUB',
      paidAt: PAID_AT,
    });

    await expect(
      billing.recordPaidPeriod({
        accountId: user.id,
        paymentId: payment.payment.id,
        startAt: new Date('2027-01-31T00:00:00.000Z'),
        endAt: new Date('2027-01-01T00:00:00.000Z'),
      }),
    ).rejects.toThrow();

    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-sub-invalid-source',
      status: 'active',
    });
    const renewal = await billing.upsertRenewal({
      accountId: user.id,
      provider: 'lava',
      providerRenewalId: 'lava-renewal-invalid-source',
      subscriptionId: subscription.id,
      status: 'succeeded',
      amountMinor: 10000,
      currency: 'RUB',
      attempts: 1,
      occurredAt: RENEWAL_AT,
    });
    const secondIntent = await paymentIntent(user.id, {
      idempotencyKey: 'intent-invalid-both',
      providerPaymentIntentId: 'lava-intent-invalid-both',
    });
    await expect(
      billing.recordPayment({
        accountId: user.id,
        provider: 'lava',
        paymentIntentId: secondIntent.paymentIntent.id,
        renewalId: renewal.id,
        amountMinor: 10000,
        currency: 'RUB',
        paidAt: PAID_AT,
      }),
    ).rejects.toThrow();
  });
});
