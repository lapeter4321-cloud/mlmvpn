import 'reflect-metadata';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { BillingAdjustmentService } from '../../dist/billing/billing-adjustment.service.js';
import { BillingRepository } from '../../dist/billing/billing.repository.js';
import { BillingWorkerService } from '../../dist/billing/billing-worker.service.js';
import { IntegrationIncidentService } from '../../dist/billing/integration-incident.service.js';
import { LavaReconciliationService } from '../../dist/billing/lava-reconciliation.service.js';
import { LavaSubscriptionCancellationService } from '../../dist/billing/lava-subscription-cancellation.service.js';
import { LavaWebhookProcessor } from '../../dist/billing/lava-webhook-processor.js';
import { PaidPeriodService } from '../../dist/billing/paid-period.service.js';
import { WebhookEventsRepository } from '../../dist/billing/webhook-events.repository.js';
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
const T0 = new Date('2027-01-01T00:00:00.000Z');
const CREATED_AT = '2026-12-01T00:00:00.000Z';

function providerError(kind = 'not_found') {
  return {
    kind,
    message: `simulated ${kind}`,
    code: null,
    httpStatus: null,
    details: null,
    retryAfterSeconds: null,
  };
}

function createFakeLavaClient() {
  const paymentIntents = new Map();
  const renewals = new Map();
  const renewalResults = new Map();
  const subscriptions = new Map();
  const searchResults = [];
  const searchPages = [];
  const renewalPages = new Map();
  const renewalListResults = new Map();
  const calls = {
    getPaymentIntent: [],
    searchPaymentIntents: [],
    getRenewal: [],
    listRenewals: [],
    getSubscription: [],
    cancelSubscription: [],
  };
  let cancelResult = { status: 'success', data: { subscription: null } };
  return {
    paymentIntents,
    renewals,
    renewalResults,
    subscriptions,
    searchResults,
    searchPages,
    renewalPages,
    renewalListResults,
    calls,
    setCancelResult(value) {
      cancelResult = value;
    },
    async getPaymentIntent(id) {
      calls.getPaymentIntent.push(id);
      const value = paymentIntents.get(id);
      return value
        ? { status: 'success', data: value }
        : { status: 'rejected', error: providerError() };
    },
    async searchPaymentIntents(query, startingAfter) {
      calls.searchPaymentIntents.push(query);
      if (searchPages.length > 0) {
        const page = startingAfter ? 1 : 0;
        return {
          status: 'success',
          data: searchPages[Math.min(page, searchPages.length - 1)],
        };
      }
      return {
        status: 'success',
        data: { data: searchResults, hasMore: false },
      };
    },
    async getRenewal(id) {
      calls.getRenewal.push(id);
      if (renewalResults.has(id)) {
        return renewalResults.get(id);
      }
      const value = renewals.get(id);
      return value
        ? { status: 'success', data: value }
        : { status: 'rejected', error: providerError() };
    },
    async listRenewals(options) {
      calls.listRenewals.push(options);
      if (renewalListResults.has(options.subscriptionId)) {
        return renewalListResults.get(options.subscriptionId);
      }
      const page = options.startingAfter ? 1 : 0;
      const pages = renewalPages.get(options.subscriptionId) ?? [
        { data: [], hasMore: false },
      ];
      return {
        status: 'success',
        data: pages[Math.min(page, pages.length - 1)],
      };
    },
    async getSubscription(id) {
      calls.getSubscription.push(id);
      const value = subscriptions.get(id);
      return value
        ? { status: 'success', data: value }
        : { status: 'rejected', error: providerError() };
    },
    async cancelSubscription(id) {
      calls.cancelSubscription.push(id);
      return cancelResult;
    },
  };
}

function providerPaymentIntent(overrides = {}) {
  return {
    id: overrides.id ?? randomUUID(),
    type: 'ONE_TIME',
    status: 'COMPLETED',
    subscriptionId: null,
    amount: { currency: 'RUB', total: 1000 },
    buyerEmail: 'buyer@example.test',
    productOfferId: 'offer-1',
    productType: 'DIGITAL_PRODUCT',
    createdAt: CREATED_AT,
    processedAt: '2026-12-01T00:01:00.000Z',
    ...overrides,
  };
}

function providerSubscription(overrides = {}) {
  return {
    id: overrides.id ?? 'lava-sub-1',
    firstPaymentIntentId: 'lava-pi-1',
    status: 'ACTIVE',
    amount: { currency: 'RUB', total: 1000 },
    nextChargeAt: null,
    cancelledAt: null,
    accessEndsAt: null,
    terminatedAt: null,
    ...overrides,
  };
}

function providerRenewal(overrides = {}) {
  return {
    id: overrides.id ?? 'lava-renewal-1',
    subscriptionId: overrides.subscriptionId ?? 'lava-sub-1',
    status: 'COMPLETED',
    amount: { currency: 'RUB', total: 1500 },
    attempts: { count: 1, max: 3, nextAttemptAt: null },
    createdAt: CREATED_AT,
    processedAt: '2026-12-01T00:01:00.000Z',
    ...overrides,
  };
}

function envelope(eventType, object, overrides = {}) {
  return {
    version: 3,
    eventId: overrides.eventId ?? randomUUID(),
    eventType,
    createdAt: overrides.createdAt ?? CREATED_AT,
    data: { object },
  };
}

describe('billing worker, reconciliation and incidents — M3-06/M3-08', () => {
  let database;
  let dbService;
  let usersRepository;
  let billing;
  let periods;
  let adjustments;
  let referrals;
  let incidents;
  let webhookEvents;
  let fakeLava;
  let processor;
  let reconciliation;
  let worker;
  let cancellation;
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
    fakeLava = createFakeLavaClient();
    const referralRepository = new ReferralRepository(dbService);
    const funding = new BillingFundingFactPort(dbService);
    const engine = new QualificationEngine(
      dbService,
      referralRepository,
      funding,
    );
    referrals = new ReferralService(dbService, referralRepository, engine);
    periods = new PaidPeriodService(dbService, billing, referrals);
    adjustments = new BillingAdjustmentService(dbService, billing, referrals);
    incidents = new IntegrationIncidentService(dbService);
    webhookEvents = new WebhookEventsRepository(dbService);
    processor = new LavaWebhookProcessor(
      dbService,
      billing,
      periods,
      adjustments,
      fakeLava,
    );
    reconciliation = new LavaReconciliationService(
      dbService,
      billing,
      periods,
      referrals,
      fakeLava,
      incidents,
    );
    worker = new BillingWorkerService(
      dbService,
      processor,
      reconciliation,
      { recoverStalePaymentCommands: async () => 0 },
      incidents,
    );
    cancellation = new LavaSubscriptionCancellationService(
      billing,
      fakeLava,
      incidents,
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
    await dbService.pool.query(
      'TRUNCATE TABLE webhook_events, reconciliation_tasks CASCADE',
    );
    fakeLava.paymentIntents.clear();
    fakeLava.renewals.clear();
    fakeLava.renewalResults.clear();
    fakeLava.subscriptions.clear();
    fakeLava.searchResults.length = 0;
    fakeLava.searchPages.length = 0;
    fakeLava.renewalPages.clear();
    fakeLava.renewalListResults.clear();
    for (const values of Object.values(fakeLava.calls)) {
      values.length = 0;
    }
    fakeLava.setCancelResult({
      status: 'success',
      data: { subscription: null },
    });
  });

  async function account(email) {
    return usersRepository.createEmailUser(email);
  }

  async function intent(user, overrides = {}) {
    const providerPaymentIntentId =
      'providerPaymentIntentId' in overrides
        ? overrides.providerPaymentIntentId
        : `lava-${randomUUID()}`;
    return (
      await billing.createPaymentIntent({
        accountId: user.id,
        provider: 'lava',
        idempotencyKey: `idem-${randomUUID()}`,
        amountMinor: 100000,
        currency: 'RUB',
        type: 'one_time',
        offerId: 'offer-1',
        status: 'pending',
        ...overrides,
        providerPaymentIntentId,
      })
    ).paymentIntent;
  }

  async function paidPeriod(email, overrides = {}) {
    const user = await account(email);
    const paymentIntent = await intent(user, overrides);
    const result = await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: paymentIntent.id,
      amountMinor: paymentIntent.amountMinor,
      currency: paymentIntent.currency,
      paidAt: overrides.paidAt ?? T0,
    });
    return { user, intent: paymentIntent, ...result };
  }

  async function storeEvent(event) {
    const raw = JSON.stringify(event);
    return (
      await webhookEvents.store({
        provider: 'lava',
        eventId: event.eventId,
        eventType: event.eventType,
        eventVersion: 3,
        providerCreatedAt: new Date(event.createdAt),
        deliveryAttempt: 1,
        dedupeKey: `lava:${event.eventId}`,
        rawBody: raw,
        rawBodyBase64: Buffer.from(raw).toString('base64'),
        rawBodySha256: createHash('sha256').update(raw).digest('hex'),
        headers: {},
        signatureVerified: true,
        status: 'inbox',
        quarantineReason: null,
        payload: event,
        normalizedEvent: event,
      })
    ).event;
  }

  test('payment.success is applied idempotently and marks the inbox row processed', async () => {
    const user = await account('worker-payment@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: 'lava-worker-payment',
    });
    const event = envelope('payment.success', {
      id: 'lava-worker-payment',
      type: 'ONE_TIME',
      status: 'COMPLETED',
      amount: { currency: 'RUB', total: 1000 },
      processedAt: T0.toISOString(),
    });
    await storeEvent(event);
    const result = await worker.processWebhookInbox(10);
    expect(result).toEqual({
      inboxHandled: 1,
      inboxIncidents: 0,
      inboxRetried: 0,
    });
    const row = await dbService.pool.query(
      'SELECT processed_at, processing_attempts FROM webhook_events',
    );
    expect(row.rows[0].processed_at).not.toBeNull();
    expect(row.rows[0].processing_attempts).toBe(1);
    const period = await dbService.pool.query(
      'SELECT start_at, end_at, status FROM billing_paid_periods',
    );
    expect(period.rows).toHaveLength(1);
    expect(period.rows[0].start_at.toISOString()).toBe(T0.toISOString());
    expect(period.rows[0].status).toBe('active');
    const payment = await dbService.pool.query(
      'SELECT payment_intent_id FROM billing_payments',
    );
    expect(payment.rows[0].payment_intent_id).toBe(paymentIntent.id);
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_financial_events',
        )
      ).rows[0].count,
    ).toBe(1);

    await dbService.pool.query(
      'UPDATE webhook_events SET processed_at = NULL, next_processing_at = NULL',
    );
    const replay = await worker.processWebhookInbox(10);
    expect(replay.inboxHandled).toBe(1);
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_payments',
        )
      ).rows[0].count,
    ).toBe(1);
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_paid_periods',
        )
      ).rows[0].count,
    ).toBe(1);
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_financial_events',
        )
      ).rows[0].count,
    ).toBe(1);
  });

  test('renewal success starts a period at the provider processed timestamp', async () => {
    const user = await account('worker-renewal@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-worker-sub',
      offerId: 'offer-1',
      status: 'active',
    });
    const event = envelope('subscription.recurring.payment.success', {
      id: 'lava-worker-renewal',
      subscriptionId: 'lava-worker-sub',
      status: 'COMPLETED',
      amount: { currency: 'RUB', total: 1500 },
      attempts: { count: 1, max: 3 },
      processedAt: T0.toISOString(),
    });
    await storeEvent(event);
    const result = await worker.processWebhookInbox(10);
    expect(result.inboxHandled).toBe(1);
    const renewal = await dbService.pool.query(
      'SELECT status, provider_renewal_id, subscription_id FROM billing_renewals',
    );
    expect(renewal.rows).toEqual([
      {
        status: 'succeeded',
        provider_renewal_id: 'lava-worker-renewal',
        subscription_id: subscription.id,
      },
    ]);
    const period = await dbService.pool.query(
      'SELECT start_at, status FROM billing_paid_periods',
    );
    expect(period.rows[0].start_at.toISOString()).toBe(T0.toISOString());
  });

  test('subscription.cancelled persists cancelledAt while access remains active until the provider end', async () => {
    const user = await account('worker-cancelled@example.test');
    await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-worker-cancelled',
      status: 'active',
    });
    const event = envelope('subscription.cancelled', {
      id: 'lava-worker-cancelled',
      status: 'ACTIVE',
      cancelledAt: '2026-12-10T14:22:31.000Z',
      accessEndsAt: '2027-01-01T00:00:00.000Z',
    });
    await storeEvent(event);
    await worker.processWebhookInbox(10);
    const row = await dbService.pool.query(
      "SELECT status, cancelled_at, next_charge_at FROM billing_subscriptions WHERE provider_subscription_id = 'lava-worker-cancelled'",
    );
    expect(row.rows[0].status).toBe('active');
    expect(row.rows[0].cancelled_at.toISOString()).toBe(
      '2026-12-10T14:22:31.000Z',
    );
    expect(row.rows[0].next_charge_at).toBeNull();
    const financial = await dbService.pool.query(
      "SELECT type FROM billing_financial_events WHERE type = 'subscription_cancelled'",
    );
    expect(financial.rows).toHaveLength(1);
    await dbService.pool.query(
      'UPDATE webhook_events SET processed_at = NULL, next_processing_at = NULL',
    );
    await worker.processWebhookInbox(10);
    expect(
      (
        await dbService.pool.query(
          "SELECT count(*)::int AS count FROM billing_financial_events WHERE type = 'subscription_cancelled'",
        )
      ).rows[0].count,
    ).toBe(1);
  });

  test('subscription.expired appends the durable expired event and terminal state', async () => {
    const user = await account('worker-expired@example.test');
    await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-worker-expired',
      status: 'active',
    });
    await storeEvent(
      envelope('subscription.expired', {
        id: 'lava-worker-expired',
        status: 'CANCELLED',
        cancelledAt: '2026-12-10T14:22:31.000Z',
        accessEndsAt: '2026-12-31T23:59:59.000Z',
      }),
    );
    await worker.processWebhookInbox(10);
    const row = await dbService.pool.query(
      "SELECT status FROM billing_subscriptions WHERE provider_subscription_id = 'lava-worker-expired'",
    );
    expect(row.rows[0].status).toBe('expired');
    const financial = await dbService.pool.query(
      "SELECT type FROM billing_financial_events WHERE type = 'subscription_expired'",
    );
    expect(financial.rows).toHaveLength(1);
  });

  test('payment.failed updates only the failed payment intent and creates no period', async () => {
    const user = await account('worker-payment-failed@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: 'lava-worker-payment-failed',
    });
    fakeLava.paymentIntents.set(
      'lava-worker-payment-failed',
      providerPaymentIntent({
        id: 'lava-worker-payment-failed',
        status: 'FAILED',
        amount: { currency: 'RUB', total: 1000 },
      }),
    );
    const event = envelope('payment.failed', {
      id: 'lava-worker-payment-failed',
      type: 'ONE_TIME',
      status: 'FAILED',
      amount: { currency: 'RUB', total: 1000 },
    });
    await storeEvent(event);
    await worker.processWebhookInbox(10);
    const row = await dbService.pool.query(
      'SELECT status FROM billing_payment_intents WHERE id = $1',
      [paymentIntent.id],
    );
    expect(row.rows[0].status).toBe('failed');
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_paid_periods',
        )
      ).rows[0].count,
    ).toBe(0);
    const financial = await dbService.pool.query(
      "SELECT type, payment_intent_id, provider_event_id FROM billing_financial_events WHERE type = 'payment_failed'",
    );
    expect(financial.rows).toHaveLength(1);
    expect(financial.rows[0].payment_intent_id).toBe(paymentIntent.id);
    await dbService.pool.query(
      'UPDATE webhook_events SET processed_at = NULL, next_processing_at = NULL',
    );
    await worker.processWebhookInbox(10);
    expect(
      (
        await dbService.pool.query(
          "SELECT count(*)::int AS count FROM billing_financial_events WHERE type = 'payment_failed'",
        )
      ).rows[0].count,
    ).toBe(1);
  });

  test('payment.failed delivered before success consults provider state and applies the completed payment', async () => {
    const user = await account('worker-order@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: 'lava-worker-order',
    });
    fakeLava.paymentIntents.set(
      'lava-worker-order',
      providerPaymentIntent({
        id: 'lava-worker-order',
        status: 'COMPLETED',
        amount: { currency: 'RUB', total: 1000 },
        processedAt: T0.toISOString(),
      }),
    );
    await storeEvent(
      envelope('payment.failed', {
        id: 'lava-worker-order',
        type: 'ONE_TIME',
        status: 'FAILED',
        amount: { currency: 'RUB', total: 1000 },
      }),
    );
    const result = await worker.processWebhookInbox(10);
    expect(result.inboxHandled).toBe(1);
    const row = await dbService.pool.query(
      'SELECT status FROM billing_payment_intents WHERE id = $1',
      [paymentIntent.id],
    );
    expect(row.rows[0].status).toBe('completed');
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_paid_periods',
        )
      ).rows[0].count,
    ).toBe(1);
  });

  test('renewal webhook missing subscription correlation stays pending, retries read, then succeeds', async () => {
    const user = await account('worker-renewal-retry@example.test');
    await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-renewal-retry-sub',
      status: 'active',
    });
    fakeLava.renewalResults.set('lava-renewal-retry', {
      status: 'unknown',
      error: providerError('network'),
    });
    await storeEvent(
      envelope('subscription.recurring.payment.success', {
        id: 'lava-renewal-retry',
        status: 'COMPLETED',
        amount: { currency: 'RUB', total: 1500 },
        attempts: { count: 1, max: 3 },
      }),
    );
    const first = await worker.processWebhookInbox(10);
    expect(first).toEqual({
      inboxHandled: 0,
      inboxIncidents: 0,
      inboxRetried: 1,
    });
    let event = await dbService.pool.query(
      'SELECT processed_at, next_processing_at, processing_attempts FROM webhook_events',
    );
    expect(event.rows[0].processed_at).toBeNull();
    expect(event.rows[0].next_processing_at).not.toBeNull();
    expect(event.rows[0].processing_attempts).toBe(1);

    fakeLava.renewalResults.set('lava-renewal-retry', {
      status: 'success',
      data: providerRenewal({
        id: 'lava-renewal-retry',
        subscriptionId: 'lava-renewal-retry-sub',
        amount: { currency: 'RUB', total: 1500 },
        processedAt: T0.toISOString(),
      }),
    });
    await dbService.pool.query(
      `UPDATE webhook_events
       SET next_processing_at = now() - interval '1 second'`,
    );
    const second = await worker.processWebhookInbox(10);
    expect(second.inboxHandled).toBe(1);
    event = await dbService.pool.query(
      'SELECT processed_at, processing_attempts FROM webhook_events',
    );
    expect(event.rows[0].processed_at).not.toBeNull();
    expect(event.rows[0].processing_attempts).toBe(2);
    const period = await dbService.pool.query(
      'SELECT start_at FROM billing_paid_periods',
    );
    expect(period.rows[0].start_at.toISOString()).toBe(T0.toISOString());
  });

  test('chargeback.initiated is recorded without cancelling the period', async () => {
    const paid = await paidPeriod('worker-chargeback@example.test');
    const event = envelope('chargeback.initiated', {
      id: 'lava-chargeback-1',
      paymentIntentId: paid.intent.providerPaymentIntentId,
      createdAt: new Date(T0.getTime() + DAY_MS).toISOString(),
    });
    await storeEvent(event);
    await worker.processWebhookInbox(10);
    const period = await dbService.pool.query(
      'SELECT status FROM billing_paid_periods WHERE id = $1',
      [paid.period.id],
    );
    expect(period.rows[0].status).toBe('active');
    const financial = await dbService.pool.query(
      "SELECT type FROM billing_financial_events WHERE type = 'chargeback_initiated'",
    );
    expect(financial.rows).toHaveLength(1);
  });

  test('refund delivered before the payment is confirmed stays pending until the period exists', async () => {
    const user = await account('worker-refund-order@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: 'lava-worker-refund-order',
    });
    const event = await storeEvent(
      envelope('refund.success', {
        id: 'lava-refund-order',
        paymentIntentId: 'lava-worker-refund-order',
        type: 'FULL',
        createdAt: '2026-12-01T00:00:00.000Z',
        amount: { currency: 'RUB', total: 1000 },
      }),
    );
    const first = await worker.processWebhookInbox(10);
    expect(first.inboxRetried).toBe(1);
    let row = await dbService.pool.query(
      'SELECT processed_at FROM webhook_events WHERE id = $1',
      [event.id],
    );
    expect(row.rows[0].processed_at).toBeNull();
    const paid = await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: paymentIntent.id,
      amountMinor: paymentIntent.amountMinor,
      currency: paymentIntent.currency,
      paidAt: T0,
    });
    await dbService.pool.query(
      `UPDATE webhook_events SET next_processing_at = now() - interval '1 second' WHERE id = $1`,
      [event.id],
    );
    const second = await worker.processWebhookInbox(10);
    expect(second.inboxHandled).toBe(1);
    row = await dbService.pool.query(
      'SELECT processed_at FROM webhook_events WHERE id = $1',
      [event.id],
    );
    expect(row.rows[0].processed_at).not.toBeNull();
    const period = await dbService.pool.query(
      'SELECT status FROM billing_paid_periods WHERE id = $1',
      [paid.period.id],
    );
    expect(period.rows[0].status).toBe('cancelled');
  });

  test('refund.success before period start cancels the period through the adjustment service', async () => {
    const paid = await paidPeriod('worker-refund@example.test');
    const event = envelope('refund.success', {
      id: 'lava-refund-1',
      paymentIntentId: paid.intent.providerPaymentIntentId,
      type: 'FULL',
      createdAt: '2026-12-01T00:00:00.000Z',
      amount: { currency: 'RUB', total: 1000 },
    });
    await storeEvent(event);
    const result = await worker.processWebhookInbox(10);
    expect(result.inboxHandled).toBe(1);
    const period = await dbService.pool.query(
      'SELECT status FROM billing_paid_periods WHERE id = $1',
      [paid.period.id],
    );
    expect(period.rows[0].status).toBe('cancelled');
    const refundEvent = await dbService.pool.query(
      "SELECT type FROM billing_financial_events WHERE type = 'refund_succeeded'",
    );
    expect(refundEvent.rows).toHaveLength(1);
  });

  test('unknown payment intent is found by provider search, linked and completed without a create retry', async () => {
    const user = await account('worker-search@example.test');
    await usersRepository.setBillingEmail(user.id, 'worker-search@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: null,
      status: 'unknown',
      offerId: 'offer-1',
      amountMinor: 100000,
      currency: 'RUB',
      type: 'one_time',
    });
    fakeLava.searchResults.push(
      providerPaymentIntent({
        id: 'lava-found-intent',
        amount: { currency: 'RUB', total: 1000 },
        buyerEmail: 'worker-search@example.test',
        productOfferId: 'offer-1',
        createdAt: new Date().toISOString(),
        processedAt: new Date().toISOString(),
      }),
    );
    const resolved =
      await reconciliation.reconcileUnknownPaymentIntents(10);
    expect(resolved).toBe(1);
    expect(fakeLava.calls.searchPaymentIntents).toEqual([
      'worker-search@example.test',
    ]);
    expect(fakeLava.calls.getPaymentIntent).toEqual([]);
    const row = await dbService.pool.query(
      'SELECT provider_payment_intent_id, status FROM billing_payment_intents WHERE id = $1',
      [paymentIntent.id],
    );
    expect(row.rows[0]).toEqual({
      provider_payment_intent_id: 'lava-found-intent',
      status: 'completed',
    });
    const periods = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM billing_paid_periods',
    );
    expect(periods.rows[0].count).toBe(1);
  });

  test('unknown renewal is reconciled by provider read before any retry', async () => {
    const user = await account('worker-unknown-renewal@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-unknown-renewal-sub',
      status: 'active',
    });
    const renewal = await billing.upsertRenewal({
      accountId: user.id,
      provider: 'lava',
      providerRenewalId: 'lava-unknown-renewal',
      subscriptionId: subscription.id,
      status: 'unknown',
      amountMinor: 150000,
      currency: 'RUB',
      attempts: 0,
      occurredAt: new Date(),
    });
    fakeLava.renewals.set(
      'lava-unknown-renewal',
      providerRenewal({
        id: 'lava-unknown-renewal',
        subscriptionId: 'lava-unknown-renewal-sub',
        amount: { currency: 'RUB', total: 1500 },
        processedAt: new Date().toISOString(),
      }),
    );
    const resolved = await reconciliation.reconcileUnknownRenewals(10);
    expect(resolved).toBe(1);
    expect(fakeLava.calls.getRenewal).toEqual(['lava-unknown-renewal']);
    const row = await dbService.pool.query(
      'SELECT status FROM billing_renewals WHERE id = $1',
      [renewal.id],
    );
    expect(row.rows[0].status).toBe('succeeded');
  });

  test('unknown subscription is reconciled by provider read', async () => {
    const user = await account('worker-unknown-sub@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-unknown-sub',
      status: 'unknown',
    });
    fakeLava.subscriptions.set(
      'lava-unknown-sub',
      providerSubscription({ id: 'lava-unknown-sub', status: 'ACTIVE' }),
    );
    const resolved = await reconciliation.reconcileUnknownSubscriptions(10);
    expect(resolved).toBe(1);
    const row = await dbService.pool.query(
      'SELECT status FROM billing_subscriptions WHERE id = $1',
      [subscription.id],
    );
    expect(row.rows[0].status).toBe('active');
  });

  test('pending payment intents reconcile provider state and back off while still pending', async () => {
    const user = await account('worker-pending@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: 'lava-pending-worker',
      status: 'pending',
    });
    fakeLava.paymentIntents.set(
      'lava-pending-worker',
      providerPaymentIntent({
        id: 'lava-pending-worker',
        status: 'PENDING',
        processedAt: null,
      }),
    );
    await reconciliation.reconcilePendingPaymentIntents(10);
    expect(fakeLava.calls.getPaymentIntent).toEqual(['lava-pending-worker']);
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_paid_periods',
        )
      ).rows[0].count,
    ).toBe(0);
    let task = await dbService.pool.query(
      "SELECT attempts, next_attempt_at FROM reconciliation_tasks WHERE task_type = 'payment_intent_pending'",
    );
    expect(task.rows).toHaveLength(1);
    expect(task.rows[0].attempts).toBe(1);
    expect(task.rows[0].next_attempt_at).not.toBeNull();
    await reconciliation.reconcilePendingPaymentIntents(10);
    expect(fakeLava.calls.getPaymentIntent).toHaveLength(1);

    fakeLava.paymentIntents.set(
      'lava-pending-worker',
      providerPaymentIntent({
        id: 'lava-pending-worker',
        status: 'COMPLETED',
        amount: { currency: 'RUB', total: 1000 },
        processedAt: T0.toISOString(),
      }),
    );
    await dbService.pool.query(
      `UPDATE reconciliation_tasks
       SET next_attempt_at = now() - interval '1 second'
       WHERE task_type = 'payment_intent_pending'`,
    );
    const resolved = await reconciliation.reconcilePendingPaymentIntents(10);
    expect(resolved).toBe(1);
    const row = await dbService.pool.query(
      'SELECT status FROM billing_payment_intents WHERE id = $1',
      [paymentIntent.id],
    );
    expect(row.rows[0].status).toBe('completed');
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_paid_periods',
        )
      ).rows[0].count,
    ).toBe(1);
    task = await dbService.pool.query(
      "SELECT count(*)::int AS count FROM reconciliation_tasks WHERE task_type = 'payment_intent_pending'",
    );
    expect(task.rows[0].count).toBe(0);
  });

  test('pending payment intent that became failed records payment_failed and clears its task', async () => {
    const user = await account('worker-pending-failed@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: 'lava-pending-failed',
      status: 'pending',
    });
    fakeLava.paymentIntents.set(
      'lava-pending-failed',
      providerPaymentIntent({
        id: 'lava-pending-failed',
        status: 'FAILED',
        processedAt: T0.toISOString(),
      }),
    );
    const resolved = await reconciliation.reconcilePendingPaymentIntents(10);
    expect(resolved).toBe(1);
    const row = await dbService.pool.query(
      'SELECT status FROM billing_payment_intents WHERE id = $1',
      [paymentIntent.id],
    );
    expect(row.rows[0].status).toBe('failed');
    const financial = await dbService.pool.query(
      "SELECT count(*)::int AS count FROM billing_financial_events WHERE type = 'payment_failed'",
    );
    expect(financial.rows[0].count).toBe(1);
  });

  test('persistently pending payment intent becomes an explicit timeout incident and stops polling', async () => {
    const user = await account('worker-pending-timeout@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: 'lava-pending-timeout',
      status: 'pending',
    });
    fakeLava.paymentIntents.set(
      'lava-pending-timeout',
      providerPaymentIntent({
        id: 'lava-pending-timeout',
        status: 'PENDING',
        processedAt: null,
      }),
    );
    await dbService.pool.query(
      `INSERT INTO reconciliation_tasks
        (task_type, entity_id, attempts, blocked, next_attempt_at)
       VALUES ('payment_intent_pending', $1, 7, false, NULL)`,
      [paymentIntent.id],
    );
    await reconciliation.reconcilePendingPaymentIntents(10);
    const incident = await dbService.pool.query(
      "SELECT reason FROM integration_incidents WHERE type = 'payment_intent_reconciliation'",
    );
    expect(incident.rows[0].reason).toBe(
      'pending_payment_intent_reconciliation_timeout',
    );
    await reconciliation.reconcilePendingPaymentIntents(10);
    expect(fakeLava.calls.getPaymentIntent).toHaveLength(1);
  });

  test('missed failed renewal that later succeeded is recovered from listRenewals', async () => {
    const user = await account('worker-missed-recovery@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-missed-recovery-sub',
      status: 'active',
      nextChargeAt: new Date(Date.now() - DAY_MS),
    });
    const paymentIntent = await intent(user, {
      type: 'subscription',
      offerId: 'offer-1',
    });
    await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: paymentIntent.id,
      amountMinor: paymentIntent.amountMinor,
      currency: paymentIntent.currency,
      paidAt: new Date(Date.now() - 40 * DAY_MS),
      subscriptionId: subscription.id,
    });
    const failed = await billing.upsertRenewal({
      accountId: user.id,
      provider: 'lava',
      providerRenewalId: 'lava-missed-recovery',
      subscriptionId: subscription.id,
      status: 'failed',
      amountMinor: 150000,
      currency: 'RUB',
      attempts: 1,
      occurredAt: new Date(Date.now() - 2 * DAY_MS),
    });
    fakeLava.renewalPages.set('lava-missed-recovery-sub', [
      {
        data: [
          providerRenewal({
            id: 'lava-missed-recovery',
            subscriptionId: 'lava-missed-recovery-sub',
            amount: { currency: 'RUB', total: 1500 },
            processedAt: new Date().toISOString(),
          }),
        ],
        hasMore: false,
      },
    ]);
    fakeLava.subscriptions.set(
      'lava-missed-recovery-sub',
      providerSubscription({
        id: 'lava-missed-recovery-sub',
        status: 'ACTIVE',
        nextChargeAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
      }),
    );
    const resolved = await reconciliation.reconcileMissedRenewals(10);
    expect(resolved).toBe(1);
    const row = await dbService.pool.query(
      'SELECT status FROM billing_renewals WHERE id = $1',
      [failed.id],
    );
    expect(row.rows[0].status).toBe('succeeded');
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_paid_periods',
        )
      ).rows[0].count,
    ).toBe(2);
  });

  test('non-terminal missed renewal stays pending with a task instead of being applied', async () => {
    const user = await account('worker-missed-retrying@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-missed-retrying-sub',
      status: 'active',
      nextChargeAt: new Date(Date.now() - DAY_MS),
    });
    const paymentIntent = await intent(user, {
      type: 'subscription',
      offerId: 'offer-1',
    });
    await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: paymentIntent.id,
      amountMinor: paymentIntent.amountMinor,
      currency: paymentIntent.currency,
      paidAt: new Date(Date.now() - 40 * DAY_MS),
      subscriptionId: subscription.id,
    });
    fakeLava.renewalPages.set('lava-missed-retrying-sub', [
      {
        data: [
          providerRenewal({
            id: 'lava-missed-retrying',
            subscriptionId: 'lava-missed-retrying-sub',
            status: 'RETRYING',
            amount: { currency: 'RUB', total: 1500 },
          }),
        ],
        hasMore: false,
      },
    ]);
    fakeLava.subscriptions.set(
      'lava-missed-retrying-sub',
      providerSubscription({
        id: 'lava-missed-retrying-sub',
        status: 'ACTIVE',
        nextChargeAt: new Date(Date.now() + DAY_MS).toISOString(),
      }),
    );
    await reconciliation.reconcileMissedRenewals(10);
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_renewals',
        )
      ).rows[0].count,
    ).toBe(0);
    const task = await dbService.pool.query(
      "SELECT attempts, next_attempt_at FROM reconciliation_tasks WHERE task_type = 'missed_renewal'",
    );
    expect(task.rows).toHaveLength(1);
    expect(task.rows[0].attempts).toBe(1);
    expect(task.rows[0].next_attempt_at).not.toBeNull();
  });

  test('listRenewals failure records an incident and backs off without applying anything', async () => {
    const user = await account('worker-missed-list-failure@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-missed-list-failure',
      status: 'active',
      nextChargeAt: new Date(Date.now() - DAY_MS),
    });
    const paymentIntent = await intent(user, {
      type: 'subscription',
      offerId: 'offer-1',
    });
    await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: paymentIntent.id,
      amountMinor: paymentIntent.amountMinor,
      currency: paymentIntent.currency,
      paidAt: new Date(Date.now() - 40 * DAY_MS),
      subscriptionId: subscription.id,
    });
    fakeLava.renewalListResults.set('lava-missed-list-failure', {
      status: 'unknown',
      error: providerError('network'),
    });
    await reconciliation.reconcileMissedRenewals(10);
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_paid_periods',
        )
      ).rows[0].count,
    ).toBe(1);
    const incident = await dbService.pool.query(
      "SELECT reason FROM integration_incidents WHERE type = 'subscription_reconciliation'",
    );
    expect(incident.rows[0].reason).toBe(
      'missed_renewal_read_or_apply_failed',
    );
    const task = await dbService.pool.query(
      "SELECT attempts FROM reconciliation_tasks WHERE task_type = 'missed_renewal'",
    );
    expect(task.rows[0].attempts).toBe(1);
  });

  test('missed renewals are applied in provider-event order even when listRenewals is newest-first', async () => {
    const user = await account('worker-missed-order@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-missed-order-sub',
      status: 'active',
      nextChargeAt: new Date(Date.now() - 10 * DAY_MS),
    });
    const paymentIntent = await intent(user, {
      type: 'subscription',
      offerId: 'offer-1',
    });
    await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: paymentIntent.id,
      amountMinor: paymentIntent.amountMinor,
      currency: paymentIntent.currency,
      paidAt: new Date(Date.now() - 70 * DAY_MS),
      subscriptionId: subscription.id,
    });
    const firstAt = new Date(Date.now() - 40 * DAY_MS);
    const secondAt = new Date(Date.now() - 10 * DAY_MS);
    fakeLava.renewalPages.set('lava-missed-order-sub', [
      {
        data: [
          providerRenewal({
            id: 'lava-missed-order-2',
            subscriptionId: 'lava-missed-order-sub',
            amount: { currency: 'RUB', total: 1500 },
            processedAt: secondAt.toISOString(),
          }),
          providerRenewal({
            id: 'lava-missed-order-1',
            subscriptionId: 'lava-missed-order-sub',
            amount: { currency: 'RUB', total: 1500 },
            processedAt: firstAt.toISOString(),
          }),
        ],
        hasMore: false,
      },
    ]);
    fakeLava.subscriptions.set(
      'lava-missed-order-sub',
      providerSubscription({
        id: 'lava-missed-order-sub',
        status: 'ACTIVE',
        nextChargeAt: new Date(Date.now() + 20 * DAY_MS).toISOString(),
      }),
    );
    const resolved = await reconciliation.reconcileMissedRenewals(10);
    expect(resolved).toBe(1);
    const periodRows = await dbService.pool.query(
      `SELECT p.start_at, p.end_at
       FROM billing_paid_periods p
       WHERE p.subscription_id = $1
       ORDER BY p.start_at`,
      [subscription.id],
    );
    expect(periodRows.rows).toHaveLength(3);
    expect(periodRows.rows[1].start_at.toISOString()).toBe(
      firstAt.toISOString(),
    );
    expect(periodRows.rows[2].start_at.toISOString()).toBe(
      secondAt.toISOString(),
    );
  });

  test('missed terminal renewals are discovered by listRenewals and applied once', async () => {
    const user = await account('worker-missed-renewal@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-missed-renewal-sub',
      status: 'active',
      nextChargeAt: new Date(Date.now() - DAY_MS),
    });
    const paymentIntent = await intent(user, {
      type: 'subscription',
      offerId: 'offer-1',
    });
    await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: paymentIntent.id,
      amountMinor: paymentIntent.amountMinor,
      currency: paymentIntent.currency,
      paidAt: new Date(Date.now() - 40 * DAY_MS),
      subscriptionId: subscription.id,
    });
    fakeLava.renewalPages.set('lava-missed-renewal-sub', [
      {
        data: [
          providerRenewal({
            id: 'lava-missed-renewal',
            subscriptionId: 'lava-missed-renewal-sub',
            amount: { currency: 'RUB', total: 1500 },
            processedAt: new Date().toISOString(),
          }),
        ],
        hasMore: false,
      },
    ]);
    fakeLava.subscriptions.set(
      'lava-missed-renewal-sub',
      providerSubscription({
        id: 'lava-missed-renewal-sub',
        status: 'ACTIVE',
        nextChargeAt: new Date(Date.now() + 30 * DAY_MS).toISOString(),
      }),
    );
    const resolved = await reconciliation.reconcileMissedRenewals(10);
    expect(resolved).toBe(1);
    expect(fakeLava.calls.listRenewals[0]).toMatchObject({
      subscriptionId: 'lava-missed-renewal-sub',
    });
    const renewal = await dbService.pool.query(
      "SELECT status FROM billing_renewals WHERE provider_renewal_id = 'lava-missed-renewal'",
    );
    expect(renewal.rows[0].status).toBe('succeeded');
    expect(
      (
        await dbService.pool.query(
          'SELECT count(*)::int AS count FROM billing_paid_periods',
        )
      ).rows[0].count,
    ).toBe(2);

    await reconciliation.reconcileMissedRenewals(10);
    expect(fakeLava.calls.listRenewals).toHaveLength(1);
  });

  test('cancellation incident is resolved and the local subscription records confirmation', async () => {
    const user = await account('worker-cancel-incident@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-cancel-incident',
      status: 'active',
    });
    const incident = await incidents.record({
      provider: 'lava',
      type: 'subscription_cancel',
      dedupeKey: 'lava:subscription-cancel:lava-cancel-incident',
      accountId: user.id,
      subscriptionId: subscription.id,
      providerSubscriptionId: 'lava-cancel-incident',
      reason: 'unknown:network',
    });
    fakeLava.subscriptions.set(
      'lava-cancel-incident',
      providerSubscription({
        id: 'lava-cancel-incident',
        status: 'CANCELLED',
        cancelledAt: '2026-12-10T14:22:31.000Z',
        accessEndsAt: '2027-01-01T00:00:00.000Z',
      }),
    );
    const resolved = await reconciliation.reconcileCancellationIncidents(10);
    expect(resolved).toBe(1);
    const local = await dbService.pool.query(
      'SELECT status, cancelled_at FROM billing_subscriptions WHERE id = $1',
      [subscription.id],
    );
    expect(local.rows[0].status).toBe('cancelled');
    expect(local.rows[0].cancelled_at.toISOString()).toBe(
      '2026-12-10T14:22:31.000Z',
    );
    const incidentRow = await incidents.findById(incident.id);
    expect(incidentRow.status).toBe('resolved');
    const history = await incidents.history(incident.id);
    expect(history.map((row) => row.action).sort()).toEqual([
      'opened',
      'resolved',
    ]);
  });

  test('deleted account subscription is read before cancel retry and confirmed cancellation is persisted', async () => {
    const user = await account('worker-deleted-sub@example.test');
    const subscription = await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-deleted-sub',
      status: 'active',
    });
    await dbService.pool.query(
      "UPDATE users SET status = 'deleted' WHERE id = $1",
      [user.id],
    );
    fakeLava.subscriptions.set(
      'lava-deleted-sub',
      providerSubscription({ id: 'lava-deleted-sub', status: 'ACTIVE' }),
    );
    await reconciliation.reconcileDeletedAccountSubscriptions(10);
    expect(fakeLava.calls.getSubscription).toEqual(['lava-deleted-sub']);
    expect(fakeLava.calls.cancelSubscription).toEqual(['lava-deleted-sub']);
    let local = await dbService.pool.query(
      'SELECT status, cancelled_at FROM billing_subscriptions WHERE id = $1',
      [subscription.id],
    );
    expect(local.rows[0]).toEqual({ status: 'active', cancelled_at: null });

    fakeLava.subscriptions.set(
      'lava-deleted-sub',
      providerSubscription({
        id: 'lava-deleted-sub',
        status: 'CANCELLED',
        cancelledAt: '2026-12-20T00:00:00.000Z',
      }),
    );
    await dbService.pool.query(
      `UPDATE reconciliation_tasks
       SET next_attempt_at = now() - interval '1 second'
       WHERE task_type = 'deleted_subscription'`,
    );
    await reconciliation.reconcileDeletedAccountSubscriptions(10);
    local = await dbService.pool.query(
      'SELECT status, cancelled_at FROM billing_subscriptions WHERE id = $1',
      [subscription.id],
    );
    expect(local.rows[0].status).toBe('cancelled');
    expect(local.rows[0].cancelled_at.toISOString()).toBe(
      '2026-12-20T00:00:00.000Z',
    );
  });

  test('deleted-account cancellation rejection is recorded and backed off instead of hammering Lava', async () => {
    const user = await account('worker-deleted-rejected@example.test');
    await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-deleted-rejected',
      status: 'active',
    });
    await dbService.pool.query(
      "UPDATE users SET status = 'deleted' WHERE id = $1",
      [user.id],
    );
    fakeLava.subscriptions.set(
      'lava-deleted-rejected',
      providerSubscription({ id: 'lava-deleted-rejected', status: 'ACTIVE' }),
    );
    fakeLava.setCancelResult({
      status: 'rejected',
      error: providerError('forbidden'),
    });
    await reconciliation.reconcileDeletedAccountSubscriptions(10);
    const firstCalls = {
      get: fakeLava.calls.getSubscription.length,
      cancel: fakeLava.calls.cancelSubscription.length,
    };
    const incident = await dbService.pool.query(
      "SELECT status, reason FROM integration_incidents WHERE type = 'subscription_reconciliation'",
    );
    expect(incident.rows[0].status).toBe('open');
    expect(incident.rows[0].reason).toMatch(/deleted_account_cancel_retry_rejected/);
    await reconciliation.reconcileDeletedAccountSubscriptions(10);
    expect({
      get: fakeLava.calls.getSubscription.length,
      cancel: fakeLava.calls.cancelSubscription.length,
    }).toEqual(firstCalls);
  });

  test('search ambiguity becomes an incident while multi-page search resolves a unique match', async () => {
    const ambiguous = await account('worker-search-ambiguous@example.test');
    await usersRepository.setBillingEmail(
      ambiguous.id,
      'worker-search-ambiguous@example.test',
    );
    await intent(ambiguous, {
      providerPaymentIntentId: null,
      status: 'unknown',
      type: 'one_time',
    });
    for (const id of ['lava-search-a', 'lava-search-b']) {
      fakeLava.searchResults.push(
        providerPaymentIntent({
          id,
          buyerEmail: 'worker-search-ambiguous@example.test',
          productOfferId: 'offer-1',
          createdAt: new Date().toISOString(),
          processedAt: new Date().toISOString(),
        }),
      );
    }
    await reconciliation.reconcileUnknownPaymentIntents(10);
    const incident = await dbService.pool.query(
      "SELECT reason FROM integration_incidents WHERE type = 'payment_intent_reconciliation'",
    );
    expect(incident.rows[0].reason).toBe(
      'payment_intent_search_ambiguous',
    );

    const paginated = await account('worker-search-paginated@example.test');
    await usersRepository.setBillingEmail(
      paginated.id,
      'worker-search-paginated@example.test',
    );
    const paymentIntent = await intent(paginated, {
      providerPaymentIntentId: null,
      status: 'unknown',
      type: 'one_time',
    });
    fakeLava.searchPages.push(
      {
        data: [
          providerPaymentIntent({
            id: 'lava-search-page-1',
            buyerEmail: 'worker-search-paginated@example.test',
            productOfferId: 'other-offer',
            createdAt: new Date().toISOString(),
            processedAt: new Date().toISOString(),
          }),
        ],
        hasMore: true,
      },
      {
        data: [
          providerPaymentIntent({
            id: 'lava-search-page-2',
            buyerEmail: 'worker-search-paginated@example.test',
            productOfferId: 'offer-1',
            createdAt: new Date().toISOString(),
            processedAt: new Date().toISOString(),
          }),
        ],
        hasMore: false,
      },
    );
    await dbService.pool.query(
      "UPDATE billing_payment_intents SET created_at = now() WHERE id = $1",
      [paymentIntent.id],
    );
    const resolved = await reconciliation.reconcileUnknownPaymentIntents(10);
    expect(resolved).toBe(1);
    const row = await dbService.pool.query(
      'SELECT provider_payment_intent_id, status FROM billing_payment_intents WHERE id = $1',
      [paymentIntent.id],
    );
    expect(row.rows[0]).toEqual({
      provider_payment_intent_id: 'lava-search-page-2',
      status: 'completed',
    });
  });

  test('invalid stored envelope becomes a durable incident and is consumed, not looped', async () => {
    const event = await storeEvent(
      envelope('payment.success', {
        id: 'lava-invalid-envelope',
        type: 'ONE_TIME',
        status: 'COMPLETED',
        amount: { currency: 'RUB', total: 1000 },
      }),
    );
    expect(event.id).toBeTruthy();
    await dbService.pool.query(
      'UPDATE webhook_events SET normalized_event = NULL, payload = NULL WHERE id = $1',
      [event.id],
    );
    const result = await worker.processWebhookInbox(10);
    expect(result.inboxIncidents).toBe(1);
    const row = await dbService.pool.query(
      'SELECT processed_at FROM webhook_events WHERE id = $1',
      [event.id],
    );
    expect(row.rows[0].processed_at).not.toBeNull();
    const incident = await dbService.pool.query(
      "SELECT reason FROM integration_incidents WHERE type = 'webhook_processing'",
    );
    expect(incident.rows[0].reason).toBe('invalid_stored_envelope');
  });

  test('transient event failures stop after the attempt cap and become an incident', async () => {
    const user = await account('worker-attempt-cap@example.test');
    await billing.upsertSubscription({
      accountId: user.id,
      provider: 'lava',
      providerSubscriptionId: 'lava-attempt-cap-sub',
      status: 'active',
    });
    fakeLava.renewalResults.set('lava-attempt-cap', {
      status: 'unknown',
      error: providerError('network'),
    });
    const event = await storeEvent(
      envelope('subscription.recurring.payment.success', {
        id: 'lava-attempt-cap',
        status: 'COMPLETED',
        amount: { currency: 'RUB', total: 1500 },
      }),
    );
    await dbService.pool.query(
      'UPDATE webhook_events SET processing_attempts = 9, next_processing_at = NULL WHERE id = $1',
      [event.id],
    );
    const result = await worker.processWebhookInbox(10);
    expect(result.inboxIncidents).toBe(1);
    const row = await dbService.pool.query(
      'SELECT processed_at, processing_attempts FROM webhook_events WHERE id = $1',
      [event.id],
    );
    expect(row.rows[0].processed_at).not.toBeNull();
    expect(row.rows[0].processing_attempts).toBe(10);
    const incident = await dbService.pool.query(
      "SELECT reason FROM integration_incidents WHERE type = 'webhook_processing'",
    );
    expect(incident.rows[0].reason).toBe('processing_attempts_exhausted');
  });

  test('expired paid-active qualification is recalculated even without a new funding event', async () => {
    const user = await account('worker-expired-q@example.test');
    const past = new Date(Date.now() - 2 * DAY_MS);
    await billing.recordPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: (await billing.createPaymentIntent({
        accountId: user.id,
        provider: 'lava',
        idempotencyKey: `idem-${randomUUID()}`,
        providerPaymentIntentId: `lava-${randomUUID()}`,
        amountMinor: 1000,
        currency: 'RUB',
        type: 'one_time',
        status: 'pending',
      })).paymentIntent.id,
      amountMinor: 1000,
      currency: 'RUB',
      paidAt: past,
    });
    await dbService.pool.query(
      `INSERT INTO account_qualification
        (account_id, qualified, reason, paid_active, qualified_direct_referrals, evaluated_at)
       VALUES ($1, true, 'paid_period', true, 0, now())`,
      [user.id],
    );
    const count =
      await reconciliation.recalculateExpiredQualifications(10);
    expect(count).toBeGreaterThanOrEqual(1);
    const row = await dbService.pool.query(
      'SELECT paid_active, qualified FROM account_qualification WHERE account_id = $1',
      [user.id],
    );
    expect(row.rows[0]).toEqual({ paid_active: false, qualified: false });
  });

  test('incident history keeps open/resolve/reopen evidence', async () => {
    const user = await account('worker-incident-history@example.test');
    const input = {
      provider: 'lava',
      type: 'webhook_processing',
      dedupeKey: `history-${randomUUID()}`,
      accountId: user.id,
      reason: 'first failure',
    };
    const first = await incidents.record(input);
    await incidents.resolve(first.id, 'handled manually');
    const reopened = await incidents.record({ ...input, reason: 'second failure' });
    expect(reopened.status).toBe('open');
    const actions = (await incidents.history(first.id)).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(['opened', 'resolved', 'reopened']));
    expect((await incidents.findById(first.id)).resolutionNote).toBeNull();
  });

  test('future unstarted period at deletion creates a durable refund-required incident', async () => {
    const user = await account('worker-future-refund@example.test');
    const paymentIntent = await intent(user);
    const paid = await periods.confirmManualPayment({
      accountId: user.id,
      provider: 'lava',
      paymentIntentId: paymentIntent.id,
      amountMinor: paymentIntent.amountMinor,
      currency: paymentIntent.currency,
      paidAt: new Date('2030-01-01T00:00:00.000Z'),
    });
    expect(paid.period.startAt.getTime()).toBeGreaterThan(Date.now());
    await cancellation.cancelForDeletedAccount(user.id);
    const row = await dbService.pool.query(
      "SELECT type, status, dedupe_key FROM integration_incidents WHERE type = 'future_period_refund'",
    );
    expect(row.rows).toEqual([
      {
        type: 'future_period_refund',
        status: 'open',
        dedupe_key: `lava:future-period-refund:${paid.period.id}`,
      },
    ]);
  });

  test('a deleted account cannot acquire a new paid period from a late payment', async () => {
    const user = await account('worker-deleted-late@example.test');
    const paymentIntent = await intent(user);
    await dbService.pool.query(
      "UPDATE users SET status = 'deleted' WHERE id = $1",
      [user.id],
    );
    await expect(
      periods.confirmManualPayment({
        accountId: user.id,
        provider: 'lava',
        paymentIntentId: paymentIntent.id,
        amountMinor: paymentIntent.amountMinor,
        currency: paymentIntent.currency,
        paidAt: new Date(),
      }),
    ).rejects.toThrow(/not active/);
    const periodRows = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM billing_paid_periods',
    );
    expect(periodRows.rows[0].count).toBe(0);
  });

  test('provider read failure during unknown reconciliation creates an incident instead of a blind retry', async () => {
    const user = await account('worker-unknown-read-fail@example.test');
    const paymentIntent = await intent(user, {
      providerPaymentIntentId: 'lava-unknown-read-fail',
      status: 'unknown',
    });
    fakeLava.paymentIntents.set('lava-unknown-read-fail', {
      ...providerPaymentIntent({ id: 'lava-unknown-read-fail' }),
      status: 'UNKNOWN',
    });
    await reconciliation.reconcileUnknownPaymentIntents(10);
    expect(fakeLava.calls.getPaymentIntent).toEqual(['lava-unknown-read-fail']);
    const incident = await dbService.pool.query(
      "SELECT type, status, reason FROM integration_incidents WHERE type = 'payment_intent_reconciliation'",
    );
    expect(incident.rows).toEqual([
      {
        type: 'payment_intent_reconciliation',
        status: 'open',
        reason: 'provider_payment_intent_unknown',
      },
    ]);
    const row = await dbService.pool.query(
      'SELECT status, provider_payment_intent_id FROM billing_payment_intents WHERE id = $1',
      [paymentIntent.id],
    );
    expect(row.rows[0]).toEqual({
      status: 'unknown',
      provider_payment_intent_id: 'lava-unknown-read-fail',
    });
    await reconciliation.reconcileUnknownPaymentIntents(10);
    expect(fakeLava.calls.getPaymentIntent).toEqual(['lava-unknown-read-fail']);
    const task = await dbService.pool.query(
      "SELECT attempts, blocked, next_attempt_at FROM reconciliation_tasks WHERE task_type = 'payment_intent'",
    );
    expect(task.rows).toHaveLength(1);
    expect(task.rows[0].attempts).toBe(1);
    expect(task.rows[0].blocked).toBe(false);
    expect(task.rows[0].next_attempt_at).not.toBeNull();
  });
});
