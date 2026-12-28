import 'reflect-metadata';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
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

const DAY_MS = 24 * 60 * 60 * 1000;
const THIRTY_DAYS_MS = 30 * DAY_MS;
const T0 = new Date('2027-01-01T00:00:00.000Z');

function at(daysFromStart = 0, extraMs = 0) {
  return new Date(T0.getTime() + daysFromStart * DAY_MS + extraMs);
}

describe('paid periods, subscriptions and renewals — M3-04', () => {
  let database;
  let dbService;
  let usersRepository;
  let billing;
  let periods;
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
    periods = new PaidPeriodService(dbService, billing, {
      recalculateForFundingChange: async (accountId) => {
        referralRecalculations.push(accountId);
      },
    });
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

  async function paymentIntent(user, overrides = {}) {
    const result = await billing.createPaymentIntent({
      accountId: user.id,
      provider: 'lava',
      idempotencyKey: `idem-${randomUUID()}`,
      providerPaymentIntentId: `lava-${randomUUID()}`,
      amountMinor: 1000,
      currency: 'RUB',
      type: 'one_time',
      status: 'pending',
      ...overrides,
    });
    return result.paymentIntent;
  }

  async function subscription(user, overrides = {}) {
    return billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: `sub-${randomUUID()}`,
      status: 'active',
      ...overrides,
    });
  }

  function manual(user, intent, paidAt, overrides = {}) {
    return {
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: intent.id,
      amountMinor: intent.amountMinor,
      currency: intent.currency,
      paidAt,
      ...overrides,
    };
  }

  function renewal(user, sub, occurredAt, overrides = {}) {
    return {
      accountId: user.id,
      provider: 'lava',
      subscriptionId: sub.id,
      providerRenewalId: `rn-${randomUUID()}`,
      status: 'succeeded',
      amountMinor: 1000,
      currency: 'RUB',
      attempts: 1,
      occurredAt,
      ...overrides,
    };
  }

  async function count(table) {
    const result = await dbService.pool.query(
      `SELECT count(*)::int AS count FROM ${table}`,
    );
    return result.rows[0].count;
  }

  test('manual payment with no existing period starts at the provider paid timestamp and is half-open 30 days', async () => {
    const user = await account('periods-manual-first@example.test');
    const intent = await paymentIntent(user);
    const result = await periods.confirmManualPayment(
      manual(user, intent, T0),
    );
    expect(result.paymentCreated).toBe(true);
    expect(result.periodCreated).toBe(true);
    expect(result.period.startAt.toISOString()).toBe(T0.toISOString());
    expect(result.period.endAt.getTime()).toBe(
      T0.getTime() + THIRTY_DAYS_MS,
    );
    expect(result.payment.amountMinor).toBe(1000);
    expect(result.payment.paidAt.toISOString()).toBe(T0.toISOString());
    const intentStatus = (
      await dbService.pool.query(
        'SELECT status FROM billing_payment_intents WHERE id = $1',
        [intent.id],
      )
    ).rows[0].status;
    expect(intentStatus).toBe('completed');
    const event = (
      await dbService.pool.query(
        'SELECT type FROM billing_financial_events WHERE payment_id = $1',
        [result.payment.id],
      )
    ).rows;
    expect(event).toEqual([{ type: 'payment_succeeded' }]);
  });

  test('manual payment extends after the latest active period, not after an expired one', async () => {
    const user = await account('periods-manual-extension@example.test');
    const first = await periods.confirmManualPayment(
      manual(user, await paymentIntent(user), at(0)),
    );
    expect(first.period.startAt.getTime()).toBe(at(0).getTime());

    const extension = await periods.confirmManualPayment(
      manual(user, await paymentIntent(user), at(1)),
    );
    expect(extension.period.startAt.toISOString()).toBe(
      first.period.endAt.toISOString(),
    );
    expect(extension.period.endAt.getTime()).toBe(
      first.period.endAt.getTime() + THIRTY_DAYS_MS,
    );

    const afterGap = await periods.confirmManualPayment(
      manual(user, await paymentIntent(user), at(70)),
    );
    expect(afterGap.period.startAt.toISOString()).toBe(at(70).toISOString());
    expect(afterGap.period.endAt.getTime()).toBe(
      at(70).getTime() + THIRTY_DAYS_MS,
    );
    expect(await count('billing_paid_periods')).toBe(3);
  });

  test('manual payment exactly at the latest period end starts at that half-open boundary', async () => {
    const user = await account('periods-boundary@example.test');
    const first = await periods.confirmManualPayment(
      manual(user, await paymentIntent(user), T0),
    );
    const second = await periods.confirmManualPayment(
      manual(user, await paymentIntent(user), first.period.endAt),
    );
    expect(second.period.startAt.toISOString()).toBe(
      first.period.endAt.toISOString(),
    );
    expect(second.period.endAt.getTime()).toBe(
      at(60).getTime(),
    );
  });

  test('manual payment is idempotent by paymentIntentId', async () => {
    const user = await account('periods-manual-idempotent@example.test');
    const intent = await paymentIntent(user);
    const first = await periods.confirmManualPayment(
      manual(user, intent, at(0)),
    );
    const second = await periods.confirmManualPayment(
      manual(user, intent, at(1)),
    );
    expect(second.paymentCreated).toBe(false);
    expect(second.periodCreated).toBe(false);
    expect(second.payment.id).toBe(first.payment.id);
    expect(second.period.id).toBe(first.period.id);
    expect(await count('billing_payments')).toBe(1);
    expect(await count('billing_paid_periods')).toBe(1);
    expect(await count('billing_financial_events')).toBe(1);
  });

  test('manual payment verifies the stored intent account, amount and currency', async () => {
    const user = await account('periods-manual-check@example.test');
    const other = await account('periods-manual-other@example.test');
    const intent = await paymentIntent(user);
    await expect(
      periods.confirmManualPayment({
        ...manual(user, intent, at(0)),
        accountId: other.id,
      }),
    ).rejects.toThrow();
    await expect(
      periods.confirmManualPayment({
        ...manual(user, intent, at(0)),
        amountMinor: 1,
      }),
    ).rejects.toThrow();
    await expect(
      periods.confirmManualPayment({
        ...manual(user, intent, at(0)),
        currency: 'USD',
      }),
    ).rejects.toThrow();
    expect(await count('billing_paid_periods')).toBe(0);
  });

  test('a failed payment intent cannot be confirmed as a successful payment', async () => {
    const user = await account('periods-manual-failed-intent@example.test');
    const intent = await paymentIntent(user, { status: 'failed' });
    await expect(
      periods.confirmManualPayment(manual(user, intent, at(0))),
    ).rejects.toThrow();
    expect(await count('billing_paid_periods')).toBe(0);
    const status = (
      await dbService.pool.query(
        'SELECT status FROM billing_payment_intents WHERE id = $1',
        [intent.id],
      )
    ).rows[0].status;
    expect(status).toBe('failed');
  });

  test('manual subscription payment creates the subscription and links the first payment intent', async () => {
    const user = await account('periods-manual-subscription@example.test');
    const intent = await paymentIntent(user, { type: 'subscription' });
    const result = await periods.confirmManualPayment({
      ...manual(user, intent, T0),
      subscription: {
        providerSubscriptionId: 'lava-subscription-first',
        offerId: 'offer-1',
      },
    });
    const subscription = (
      await dbService.pool.query(
        'SELECT id, first_payment_intent_id, status FROM billing_subscriptions WHERE provider_subscription_id = $1',
        ['lava-subscription-first'],
      )
    ).rows[0];
    expect(subscription.first_payment_intent_id).toBe(intent.id);
    expect(subscription.status).toBe('active');
    expect(result.payment.subscriptionId).toBe(subscription.id);
    expect(result.period.subscriptionId).toBe(subscription.id);
    expect(await count('billing_subscriptions')).toBe(1);
  });

  test('concurrent manual payments are serialized into contiguous periods', async () => {
    const user = await account('periods-manual-concurrent@example.test');
    const firstIntent = await paymentIntent(user);
    const secondIntent = await paymentIntent(user);
    await Promise.all([
      periods.confirmManualPayment(manual(user, firstIntent, T0)),
      periods.confirmManualPayment(manual(user, secondIntent, T0)),
    ]);
    const rows = (
      await dbService.pool.query(
        'SELECT start_at, end_at FROM billing_paid_periods ORDER BY start_at',
      )
    ).rows;
    expect(rows).toHaveLength(2);
    expect(rows[0].start_at.toISOString()).toBe(T0.toISOString());
    expect(rows[1].start_at.toISOString()).toBe(
      rows[0].end_at.toISOString(),
    );
    expect(rows[1].end_at.getTime()).toBe(
      rows[0].start_at.getTime() + 2 * THIRTY_DAYS_MS,
    );
  });

  test('successful recurring renewal starts at its provider timestamp and is idempotent by renewal id', async () => {
    const user = await account('periods-renewal-success@example.test');
    const sub = await subscription(user);
    const input = renewal(user, sub, T0);
    const first = await periods.applyRecurringRenewal(input);
    expect(first.renewal.status).toBe('succeeded');
    expect(first.periodCreated).toBe(true);
    expect(first.period.startAt.toISOString()).toBe(T0.toISOString());
    expect(first.period.endAt.getTime()).toBe(
      T0.getTime() + THIRTY_DAYS_MS,
    );
    expect(first.renewal.subscriptionId).toBe(sub.id);

    const second = await periods.applyRecurringRenewal(input);
    expect(second.periodCreated).toBe(false);
    expect(second.period.id).toBe(first.period.id);
    expect(await count('billing_payments')).toBe(1);
    expect(await count('billing_paid_periods')).toBe(1);
    expect(await count('billing_renewals')).toBe(1);
    expect(await count('billing_financial_events')).toBe(1);
  });

  test('delayed renewal starts at the provider timestamp and does not backfill the gap', async () => {
    const user = await account('periods-renewal-gap@example.test');
    const initialIntent = await paymentIntent(user, {
      type: 'subscription',
    });
    const initial = await periods.confirmManualPayment({
      ...manual(user, initialIntent, T0),
      subscription: {
        providerSubscriptionId: 'lava-sub-renewal-gap',
      },
    });
    const subscriptionId = initial.period.subscriptionId;
    expect(subscriptionId).not.toBeNull();
    const renewed = await periods.applyRecurringRenewal(
      renewal(user, { id: subscriptionId }, at(40)),
    );
    expect(renewed.period.startAt.toISOString()).toBe(at(40).toISOString());
    expect(renewed.period.endAt.getTime()).toBe(
      at(40).getTime() + THIRTY_DAYS_MS,
    );
    expect(renewed.period.startAt.getTime()).toBeGreaterThan(
      initial.period.endAt.getTime(),
    );
  });

  test('failed renewal creates no payment or period and gives no grace access', async () => {
    const user = await account('periods-renewal-failed@example.test');
    const sub = await subscription(user);
    const failed = await periods.applyRecurringRenewal(
      renewal(user, sub, T0, {
        status: 'failed',
        attempts: 3,
      }),
    );
    expect(failed.renewal.status).toBe('failed');
    expect(failed.renewal.attempts).toBe(3);
    expect(failed.payment).toBeNull();
    expect(failed.period).toBeNull();
    expect(await count('billing_payments')).toBe(0);
    expect(await count('billing_paid_periods')).toBe(0);
    expect(await count('billing_financial_events')).toBe(1);
    const eventType = (
      await dbService.pool.query(
        'SELECT type FROM billing_financial_events',
      )
    ).rows[0].type;
    expect(eventType).toBe('renewal_failed');
  });

  test('a failed renewal can later succeed with the real charge time and then create its period', async () => {
    const user = await account('periods-renewal-retry@example.test');
    const sub = await subscription(user);
    const failed = await periods.applyRecurringRenewal(
      renewal(user, sub, T0, {
        providerRenewalId: 'retry-renewal',
        status: 'failed',
        attempts: 1,
      }),
    );
    expect(failed.renewal.status).toBe('failed');

    const successAt = at(1);
    const succeeded = await periods.applyRecurringRenewal(
      renewal(user, sub, successAt, {
        providerRenewalId: 'retry-renewal',
        status: 'succeeded',
        attempts: 2,
      }),
    );
    expect(succeeded.renewal.status).toBe('succeeded');
    expect(succeeded.renewal.occurredAt.toISOString()).toBe(
      successAt.toISOString(),
    );
    expect(succeeded.renewal.attempts).toBe(2);
    expect(succeeded.period.startAt.toISOString()).toBe(
      successAt.toISOString(),
    );
    expect(succeeded.period.endAt.getTime()).toBe(
      successAt.getTime() + THIRTY_DAYS_MS,
    );
    expect(await count('billing_payments')).toBe(1);
    expect(await count('billing_paid_periods')).toBe(1);
    expect(await count('billing_renewals')).toBe(1);
    const eventTypes = (
      await dbService.pool.query(
        'SELECT type FROM billing_financial_events ORDER BY created_at, type',
      )
    ).rows.map((row) => row.type);
    expect(eventTypes).toEqual(['renewal_failed', 'renewal_succeeded']);
  });

  test('a succeeded renewal cannot later be turned into a failed one', async () => {
    const user = await account('periods-renewal-late-failure@example.test');
    const sub = await subscription(user);
    const succeeded = await periods.applyRecurringRenewal(
      renewal(user, sub, T0, {
        providerRenewalId: 'late-failure-renewal',
        status: 'succeeded',
      }),
    );
    await expect(
      periods.applyRecurringRenewal(
        renewal(user, sub, at(1), {
          providerRenewalId: 'late-failure-renewal',
          status: 'failed',
          attempts: 2,
        }),
      ),
    ).rejects.toThrow();
    expect(await count('billing_renewals')).toBe(1);
    expect(await count('billing_payments')).toBe(1);
    expect(await count('billing_paid_periods')).toBe(1);
    expect(succeeded.renewal.status).toBe('succeeded');
  });

  test('an early recurring renewal is rejected without an overlapping period', async () => {
    const user = await account('periods-renewal-early@example.test');
    const sub = await subscription(user);
    await periods.confirmManualPayment(
      manual(user, await paymentIntent(user), T0),
    );
    await expect(
      periods.applyRecurringRenewal(
        renewal(user, sub, at(10), { providerRenewalId: 'early-renewal' }),
      ),
    ).rejects.toThrow(/overlaps/);
    expect(await count('billing_renewals')).toBe(0);
    expect(await count('billing_payments')).toBe(1);
    expect(await count('billing_paid_periods')).toBe(1);
  });

  test('provider IDs resolve to internal ledger rows for webhook correlation', async () => {
    const user = await account('periods-provider-lookup@example.test');
    const intent = await paymentIntent(user, {
      providerPaymentIntentId: 'lava-lookup-intent',
    });
    const sub = await subscription(user, {
      providerSubscriptionId: 'lava-lookup-subscription',
    });
    const renewalRow = await billing.upsertRenewal({
      accountId: user.id,
      provider: 'lava',
      providerRenewalId: 'lava-lookup-renewal',
      subscriptionId: sub.id,
      status: 'unknown',
      amountMinor: 1000,
      currency: 'RUB',
      attempts: 0,
      occurredAt: T0,
    });
    expect(
      (
        await billing.findPaymentIntentByProviderPaymentIntentId(
          'lava',
          'lava-lookup-intent',
        )
      )?.id,
    ).toBe(intent.id);
    expect(
      (
        await billing.findSubscriptionByProviderSubscriptionId(
          'lava',
          'lava-lookup-subscription',
        )
      )?.id,
    ).toBe(sub.id);
    expect(
      (
        await billing.findRenewalByProviderRenewalId(
          'lava',
          'lava-lookup-renewal',
        )
      )?.id,
    ).toBe(renewalRow.id);
  });

  test('subscription history keeps each renewal outcome and the periods it produced', async () => {
    const user = await account('periods-subscription-history@example.test');
    const sub = await subscription(user);
    const first = await periods.applyRecurringRenewal(
      renewal(user, sub, T0, { providerRenewalId: 'history-1' }),
    );
    const second = await periods.applyRecurringRenewal(
      renewal(user, sub, at(30), { providerRenewalId: 'history-2' }),
    );
    const failed = await periods.applyRecurringRenewal(
      renewal(user, sub, at(60), {
        providerRenewalId: 'history-3',
        status: 'failed',
        attempts: 3,
      }),
    );

    expect(second.period.startAt.toISOString()).toBe(
      first.period.endAt.toISOString(),
    );
    expect(failed.period).toBeNull();
    const renewals = (
      await dbService.pool.query(
        'SELECT provider_renewal_id, status, attempts FROM billing_renewals ORDER BY occurred_at',
      )
    ).rows;
    expect(renewals).toEqual([
      { provider_renewal_id: 'history-1', status: 'succeeded', attempts: 1 },
      { provider_renewal_id: 'history-2', status: 'succeeded', attempts: 1 },
      { provider_renewal_id: 'history-3', status: 'failed', attempts: 3 },
    ]);
    expect(await count('billing_paid_periods')).toBe(2);
    const subscriptionRow = (
      await dbService.pool.query(
        'SELECT status FROM billing_subscriptions WHERE id = $1',
        [sub.id],
      )
    ).rows[0];
    expect(subscriptionRow.status).toBe('active');
  });
});
