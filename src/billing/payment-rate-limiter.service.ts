import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { clearTimeout, setTimeout } from 'node:timers';
import { Redis } from 'ioredis';
import type { RateLimiterMemory as RateLimiterMemoryType } from 'rate-limiter-flexible';
import RateLimiterRedis from 'rate-limiter-flexible/lib/RateLimiterRedis.js';
import RateLimiterRes from 'rate-limiter-flexible/lib/RateLimiterRes.js';
import { loadEnv } from '../config/env.js';

export interface PaymentRateLimitDecision {
  allowed: boolean;
  limit: number;
  totalHits: number;
  retryAfterSeconds: number;
}

const PAYMENT_LIMIT = 10;
const PAYMENT_WINDOW_SECONDS = 600;

/**
 * Account-scoped limiter for new payment initiations. Idempotent replays are
 * handled before this limiter. Valkey keeps the limit shared; a memory
 * insurance limiter prevents a Valkey outage from disabling checkout entirely.
 */
@Injectable()
export class PaymentRateLimiterService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PaymentRateLimiterService.name);
  private readonly client: Redis;
  private readonly limiter: RateLimiterRedis;
  private memoryLimiter: RateLimiterMemoryType | undefined;

  constructor() {
    const env = loadEnv();
    this.client = new Redis(env.VALKEY_URL, {
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 2_000,
      maxRetriesPerRequest: 1,
    });
    this.client.on('error', (error) => {
      this.logger.warn(`Valkey payment rate-limit error: ${error.message}`);
    });
    this.limiter = new RateLimiterRedis({
      storeClient: this.client,
      keyPrefix: 'mlmvpn:billing:payments',
      points: PAYMENT_LIMIT,
      duration: PAYMENT_WINDOW_SECONDS,
    });
  }

  async onModuleInit(): Promise<void> {
    if (this.client.status === 'ready') {
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.client.connect(),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 1_500);
        }),
      ]);
    } catch {
      this.logger.warn(
        'Valkey payment rate-limit store unavailable; using memory insurance',
      );
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async consume(accountId: string): Promise<PaymentRateLimitDecision> {
    try {
      const result = await this.limiter.consume(accountId);
      return {
        allowed: true,
        limit: PAYMENT_LIMIT,
        totalHits: result.consumedPoints,
        retryAfterSeconds: 0,
      };
    } catch (rejected) {
      if (rejected instanceof RateLimiterRes) {
        return this.blockedDecision(rejected);
      }
      if (!this.memoryLimiter) {
        const { default: RateLimiterMemory } = await import(
          'rate-limiter-flexible/lib/RateLimiterMemory.js'
        );
        this.memoryLimiter = new RateLimiterMemory({
          points: PAYMENT_LIMIT,
          duration: PAYMENT_WINDOW_SECONDS,
        });
      }
      try {
        const result = await this.memoryLimiter.consume(accountId);
        return {
          allowed: true,
          limit: PAYMENT_LIMIT,
          totalHits: result.consumedPoints,
          retryAfterSeconds: 0,
        };
      } catch (memoryRejected) {
        if (memoryRejected instanceof RateLimiterRes) {
          return this.blockedDecision(memoryRejected);
        }
        throw memoryRejected;
      }
    }
  }

  private blockedDecision(rejected: RateLimiterRes): PaymentRateLimitDecision {
    return {
      allowed: false,
      limit: PAYMENT_LIMIT,
      totalHits: Math.max(rejected.consumedPoints, PAYMENT_LIMIT + 1),
      retryAfterSeconds: Math.max(
        1,
        Math.ceil(rejected.msBeforeNext / 1_000),
      ),
    };
  }

  onModuleDestroy(): void {
    if (this.client.status !== 'end') {
      this.client.disconnect();
    }
  }
}
