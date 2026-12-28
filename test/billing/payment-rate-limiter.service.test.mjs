import 'reflect-metadata';
import process from 'node:process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import { PaymentRateLimiterService } from '../../dist/billing/payment-rate-limiter.service.js';
import { startAuthValkey } from '../auth/helpers/valkey.mjs';

describe('payment initiation rate limit — M3-11', () => {
  let valkey;
  let limiter;
  let limiter2;
  let previousEnv;

  beforeAll(async () => {
    valkey = await startAuthValkey();
    previousEnv = {};
    const env = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://mlmvpn:mlmvpn@127.0.0.1:5433/mlmvpn',
      VALKEY_URL: valkey.url,
      AUTH_SECRET: '0123456789abcdef0123456789abcdef',
    };
    for (const [key, value] of Object.entries(env)) {
      previousEnv[key] = process.env[key];
      process.env[key] = value;
    }
    limiter = new PaymentRateLimiterService();
    limiter2 = new PaymentRateLimiterService();
    await limiter.onModuleInit();
    await limiter2.onModuleInit();
  }, 180_000);

  afterAll(async () => {
    limiter?.onModuleDestroy();
    limiter2?.onModuleDestroy();
    await valkey?.stop();
    for (const [key, value] of Object.entries(previousEnv ?? {})) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }, 120_000);

  test('allows ten new payment attempts per account and rejects the eleventh', async () => {
    const accountId = randomUUID();
    for (let attempt = 1; attempt <= 10; attempt += 1) {
      const decision = await limiter.consume(accountId);
      expect(decision).toMatchObject({
        allowed: true,
        limit: 10,
        totalHits: attempt,
      });
    }
    const blocked = await limiter.consume(accountId);
    expect(blocked).toMatchObject({
      allowed: false,
      limit: 10,
      totalHits: 11,
    });
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);
    // A second instance must see the same shared counter; this fails if the
    // test silently fell back to per-process memory limits.
    const shared = await limiter2.consume(accountId);
    expect(shared.allowed).toBe(false);
    const otherAccount = await limiter.consume(randomUUID());
    expect(otherAccount.allowed).toBe(true);
  });
});
