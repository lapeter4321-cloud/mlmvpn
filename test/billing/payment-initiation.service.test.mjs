import 'reflect-metadata';
import process from 'node:process';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import { BillingRepository } from '../../dist/billing/billing.repository.js';
import { IntegrationIncidentService } from '../../dist/billing/integration-incident.service.js';
import { PaymentInitiationService } from '../../dist/billing/payment-initiation.service.js';
import { BillingPaymentCommandRepository } from '../../dist/billing/payment-command.repository.js';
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
  LAVA_OFFER_ID_ONE_TIME: 'offer-one-time',
  LAVA_OFFER_ID_RECURRING: 'offer-recurring',
  LAVA_TARIFF_PRICE_MINOR: '30000',
  LAVA_TARIFF_CURRENCY: 'RUB',
};

function providerError(kind = 'validation') {
  return {
    kind,
    message: `simulated ${kind}`,
    code: null,
    httpStatus: null,
    details: null,
    retryAfterSeconds: null,
  };
}

function createFakeLava() {
  let result = {
    status: 'success',
    data: {
      id: 'lava-invoice-1',
      status: 'NEW',
      amountTotal: { currency: 'RUB', amount: 300 },
      paymentUrl: 'https://pay.lava.test/invoice-1',
    },
  };
  const calls = [];
  let beforeCall = null;
  return {
    calls,
    setResult(value) {
      result = value;
    },
    setBeforeCall(callback) {
      beforeCall = callback;
    },
    async createInvoice(request) {
      if (beforeCall) {
        await beforeCall();
      }
      calls.push(request);
      return result;
    },
  };
}

describe('payment initiation — M3-09', () => {
  let database;
  let dbService;
  let usersRepository;
  let billing;
  let commands;
  let service;
  let fakeLava;
  let rateLimitAllowed;
  let rateLimitCalls;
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
    commands = new BillingPaymentCommandRepository(dbService);
    fakeLava = createFakeLava();
    rateLimitAllowed = true;
    rateLimitCalls = [];
    service = new PaymentInitiationService(
      dbService,
      billing,
      commands,
      usersRepository,
      fakeLava,
      new IntegrationIncidentService(dbService),
      {
        consume: async (accountId) => {
          rateLimitCalls.push(accountId);
          return {
            allowed: rateLimitAllowed,
            limit: 10,
            totalHits: rateLimitCalls.length,
            retryAfterSeconds: rateLimitAllowed ? 0 : 600,
          };
        },
      },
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
    fakeLava.calls.length = 0;
    fakeLava.setBeforeCall(null);
    rateLimitAllowed = true;
    rateLimitCalls.length = 0;
    fakeLava.setResult({
      status: 'success',
      data: {
        id: 'lava-invoice-1',
        status: 'NEW',
        amountTotal: { currency: 'RUB', amount: 300 },
        paymentUrl: 'https://pay.lava.test/invoice-1',
      },
    });
  });

  async function paidUser(email) {
    const user = await usersRepository.createEmailUser(email);
    await usersRepository.setBillingEmail(user.id, email);
    return user;
  }

  test('one-time payment commits intent and command before Lava, returns paymentUrl, and replays without another call', async () => {
    const user = await paidUser('initiate-one@example.test');
    let duringCall;
    fakeLava.setResult({
      status: 'success',
      data: {
        id: 'lava-invoice-1',
        status: 'NEW',
        amountTotal: { currency: 'RUB', amount: 300 },
        paymentUrl: 'https://pay.lava.test/invoice-1',
      },
    });
    fakeLava.setBeforeCall(async () => {
      duringCall = (
        await dbService.pool.query(
          `SELECT c.status AS command_status, i.status AS intent_status
           FROM billing_payment_commands c
           JOIN billing_payment_intents i ON i.id = c.payment_intent_id`,
        )
      ).rows[0];
    });
    const first = await service.createPayment(user.id, 'one_time', 'key-1');
    expect(first).toMatchObject({
      variant: 'one_time',
      status: 'pending',
      paymentUrl: 'https://pay.lava.test/invoice-1',
      replayed: false,
    });
    expect(duringCall).toEqual({
      command_status: 'pending',
      intent_status: 'new',
    });
    expect(fakeLava.calls).toHaveLength(1);
    expect(fakeLava.calls[0]).toMatchObject({
      email: 'initiate-one@example.test',
      offerId: 'offer-one-time',
      currency: 'RUB',
      periodicity: 'ONE_TIME',
    });
    const db = await dbService.pool.query(
      `SELECT i.provider_payment_intent_id, i.status AS intent_status,
              c.status AS command_status, c.variant, c.amount_minor, c.currency
       FROM billing_payment_intents i
       JOIN billing_payment_commands c ON c.payment_intent_id = i.id`,
    );
    expect(db.rows[0]).toEqual({
      provider_payment_intent_id: 'lava-invoice-1',
      intent_status: 'pending',
      command_status: 'succeeded',
      variant: 'one_time',
      amount_minor: '30000',
      currency: 'RUB',
    });
    rateLimitAllowed = false;
    const replay = await service.createPayment(user.id, 'one_time', 'key-1');
    expect(replay).toMatchObject({
      paymentIntentId: first.paymentIntentId,
      paymentUrl: 'https://pay.lava.test/invoice-1',
      replayed: true,
    });
    expect(fakeLava.calls).toHaveLength(1);
    expect(rateLimitCalls).toHaveLength(1);
  });

  test('recurring uses the recurring offer and SUBSCRIPTION periodicity', async () => {
    const user = await paidUser('initiate-recurring@example.test');
    const result = await service.createPayment(user.id, 'recurring', 'key-r');
    expect(result.variant).toBe('recurring');
    expect(fakeLava.calls[0]).toMatchObject({
      offerId: 'offer-recurring',
      periodicity: 'MONTHLY',
      currency: 'RUB',
    });
    const row = await dbService.pool.query(
      'SELECT type, status FROM billing_payment_intents WHERE id = $1',
      [result.paymentIntentId],
    );
    expect(row.rows[0]).toEqual({ type: 'subscription', status: 'pending' });
  });

  test('same idempotency key with another variant is rejected without a provider call', async () => {
    const user = await paidUser('initiate-conflict@example.test');
    await service.createPayment(user.id, 'one_time', 'key-conflict');
    await expect(
      service.createPayment(user.id, 'recurring', 'key-conflict'),
    ).rejects.toThrow(/different tariff variant/);
    expect(fakeLava.calls).toHaveLength(1);
  });

  test('missing billing_email fails before any provider call', async () => {
    const user = await usersRepository.createEmailUser(
      'initiate-no-email@example.test',
    );
    await expect(
      service.createPayment(user.id, 'one_time', 'key-email'),
    ).rejects.toThrow(/billing_email/);
    expect(fakeLava.calls).toHaveLength(0);
    const intents = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM billing_payment_intents',
    );
    expect(intents.rows[0].count).toBe(0);
  });

  test('a rate-limited account cannot create another payment or reach Lava', async () => {
    const user = await paidUser('initiate-rate-limit@example.test');
    rateLimitAllowed = false;
    await expect(
      service.createPayment(user.id, 'one_time', 'key-rate-limit'),
    ).rejects.toMatchObject({ status: 429 });
    expect(rateLimitCalls).toEqual([user.id]);
    expect(fakeLava.calls).toHaveLength(0);
    const rows = await dbService.pool.query(
      `SELECT
         (SELECT count(*)::int FROM billing_payment_intents) AS intents,
         (SELECT count(*)::int FROM billing_payment_commands) AS commands`,
    );
    expect(rows.rows[0]).toEqual({ intents: 0, commands: 0 });
  });

  test('missing offer configuration is a 503 and creates no intent or command', async () => {
    const user = await paidUser('initiate-no-offer@example.test');
    const previous = process.env.LAVA_OFFER_ID_ONE_TIME;
    delete process.env.LAVA_OFFER_ID_ONE_TIME;
    try {
      await expect(
        service.createPayment(user.id, 'one_time', 'key-no-offer'),
      ).rejects.toThrow(/offer ID/);
      expect(fakeLava.calls).toHaveLength(0);
      const rows = await dbService.pool.query(
        `SELECT
           (SELECT count(*)::int FROM billing_payment_intents) AS intents,
           (SELECT count(*)::int FROM billing_payment_commands) AS commands`,
      );
      expect(rows.rows[0]).toEqual({ intents: 0, commands: 0 });
    } finally {
      if (previous === undefined) {
        delete process.env.LAVA_OFFER_ID_ONE_TIME;
      } else {
        process.env.LAVA_OFFER_ID_ONE_TIME = previous;
      }
    }
  });

  test('provider rejection fails the command and replay does not call Lava again', async () => {
    const user = await paidUser('initiate-rejected@example.test');
    fakeLava.setResult({
      status: 'rejected',
      error: providerError('validation'),
    });
    const first = await service.createPayment(user.id, 'one_time', 'key-reject');
    expect(first.status).toBe('failed');
    expect(first.paymentUrl).toBeNull();
    const replay = await service.createPayment(user.id, 'one_time', 'key-reject');
    expect(replay.status).toBe('failed');
    expect(replay.replayed).toBe(true);
    expect(fakeLava.calls).toHaveLength(1);
    const state = await dbService.pool.query(
      `SELECT i.status AS intent_status, c.status AS command_status
       FROM billing_payment_intents i
       JOIN billing_payment_commands c ON c.payment_intent_id = i.id`,
    );
    expect(state.rows[0]).toEqual({
      intent_status: 'failed',
      command_status: 'failed',
    });
  });

  test('unknown result leaves command and intent unknown, and replay never retries invoice creation', async () => {
    const user = await paidUser('initiate-unknown@example.test');
    fakeLava.setResult({
      status: 'unknown',
      error: providerError('network'),
    });
    const first = await service.createPayment(user.id, 'one_time', 'key-unknown');
    expect(first.status).toBe('unknown');
    expect(first.paymentUrl).toBeNull();
    const replay = await service.createPayment(user.id, 'one_time', 'key-unknown');
    expect(replay.status).toBe('unknown');
    expect(replay.replayed).toBe(true);
    expect(fakeLava.calls).toHaveLength(1);
    const state = await dbService.pool.query(
      `SELECT i.status AS intent_status, c.status AS command_status
       FROM billing_payment_intents i
       JOIN billing_payment_commands c ON c.payment_intent_id = i.id`,
    );
    expect(state.rows[0]).toEqual({
      intent_status: 'unknown',
      command_status: 'unknown',
    });
    const incident = await dbService.pool.query(
      "SELECT type, status, reason FROM integration_incidents WHERE type = 'payment_initiation'",
    );
    expect(incident.rows).toEqual([
      {
        type: 'payment_initiation',
        status: 'open',
        reason: 'network',
      },
    ]);
  });

  test('a stale recovery that wins during the provider call is not overwritten by finish', async () => {
    const user = await paidUser('initiate-race@example.test');
    fakeLava.setBeforeCall(async () => {
      await dbService.pool.query(
        `UPDATE billing_payment_commands
         SET created_at = now() - interval '10 minutes'`,
      );
      await service.recoverStalePaymentCommands(10);
    });
    const result = await service.createPayment(user.id, 'one_time', 'key-race');
    expect(result).toMatchObject({
      status: 'unknown',
      paymentUrl: null,
    });
    const state = await dbService.pool.query(
      `SELECT i.status AS intent_status, i.provider_payment_intent_id,
              c.status AS command_status
       FROM billing_payment_intents i
       JOIN billing_payment_commands c ON c.payment_intent_id = i.id`,
    );
    expect(state.rows[0]).toEqual({
      intent_status: 'unknown',
      provider_payment_intent_id: null,
      command_status: 'unknown',
    });
    const incidents = await dbService.pool.query(
      "SELECT count(*)::int AS count FROM integration_incidents WHERE type = 'payment_initiation'",
    );
    expect(incidents.rows[0].count).toBe(1);
  });

  test('stale pending commands become unknown, enter reconciliation incident history and do not call Lava', async () => {
    const user = await paidUser('initiate-stale@example.test');
    const key = `billing-payment:${user.id}:stale-key`;
    const created = await dbService.db.transaction(async (tx) => {
      const intent = await billing.createPaymentIntentInTransaction(tx, {
        accountId: user.id,
        provider: 'lava',
        idempotencyKey: key,
        offerId: 'offer-one-time',
        amountMinor: 30000,
        currency: 'RUB',
        type: 'one_time',
        status: 'new',
      });
      const command = await commands.createInTransaction(tx, {
        paymentIntentId: intent.paymentIntent.id,
        accountId: user.id,
        provider: 'lava',
        variant: 'one_time',
        offerId: 'offer-one-time',
        amountMinor: 30000,
        currency: 'RUB',
      });
      return { intent, command };
    });
    await dbService.pool.query(
      `UPDATE billing_payment_commands SET created_at = now() - interval '10 minutes' WHERE id = $1`,
      [created.command.id],
    );
    const recovered = await service.recoverStalePaymentCommands(10);
    expect(recovered).toBe(1);
    expect(fakeLava.calls).toHaveLength(0);
    const state = await dbService.pool.query(
      `SELECT i.status AS intent_status, c.status AS command_status
       FROM billing_payment_intents i
       JOIN billing_payment_commands c ON c.payment_intent_id = i.id`,
    );
    expect(state.rows[0]).toEqual({
      intent_status: 'unknown',
      command_status: 'unknown',
    });
    const incident = await dbService.pool.query(
      "SELECT type, status, reason FROM integration_incidents WHERE type = 'payment_initiation'",
    );
    expect(incident.rows).toEqual([
      {
        type: 'payment_initiation',
        status: 'open',
        reason: 'payment_command_process_interrupted',
      },
    ]);
  });

  test('invalid provider invoice amount is not returned as a checkout URL', async () => {
    const user = await paidUser('initiate-bad-amount@example.test');
    fakeLava.setResult({
      status: 'success',
      data: {
        id: 'lava-invoice-bad',
        status: 'NEW',
        amountTotal: { currency: 'RUB', amount: 299 },
        paymentUrl: 'https://pay.lava.test/bad',
      },
    });
    const result = await service.createPayment(user.id, 'one_time', 'key-bad');
    expect(result.status).toBe('unknown');
    expect(result.paymentUrl).toBeNull();
    const row = await dbService.pool.query(
      'SELECT provider_payment_intent_id, status FROM billing_payment_intents WHERE id = $1',
      [result.paymentIntentId],
    );
    expect(row.rows[0]).toEqual({
      provider_payment_intent_id: 'lava-invoice-bad',
      status: 'unknown',
    });
  });
});
