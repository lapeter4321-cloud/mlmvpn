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
import { readAuthRateLimitConfig } from './rate-limit.config.js';

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  totalHits: number;
  retryAfterSeconds: number;
  resetSeconds: number;
}

/**
 * Shared auth limiter backed by Valkey. A memory insurance limiter keeps auth
 * available during a Valkey outage, with per-instance (less strict) limits.
 */
@Injectable()
export class AuthRateLimiterService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AuthRateLimiterService.name);
  private readonly client: Redis;
  private readonly limiter: RateLimiterRedis;
  private readonly limit: number;
  private readonly durationSeconds: number;
  private readonly blockSeconds: number;
  private memoryLimiter: RateLimiterMemoryType | undefined;

  constructor() {
    const config = readAuthRateLimitConfig();
    const env = loadEnv();
    this.limit = config.limit;
    this.durationSeconds = Math.max(1, Math.ceil(config.ttlMs / 1_000));
    this.blockSeconds = Math.max(0, Math.ceil(config.blockMs / 1_000));
    this.client = new Redis(env.VALKEY_URL, {
      lazyConnect: true,
      enableOfflineQueue: false,
      connectTimeout: 2_000,
      maxRetriesPerRequest: 1,
    });
    this.client.on('error', (error) => {
      this.logger.warn(`Valkey rate-limit connection error: ${error.message}`);
    });
    this.limiter = new RateLimiterRedis({
      storeClient: this.client,
      keyPrefix: config.keyPrefix,
      points: config.limit,
      duration: this.durationSeconds,
      blockDuration: this.blockSeconds,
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
      this.logger.warn('Valkey rate-limit store unavailable; using memory insurance');
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async consume(key: string): Promise<RateLimitDecision> {
    try {
      const result = await this.limiter.consume(key);
      return {
        allowed: true,
        limit: this.limit,
        totalHits: result.consumedPoints,
        retryAfterSeconds: 0,
        resetSeconds: Math.max(1, Math.ceil(result.msBeforeNext / 1_000)),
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
          points: this.limit,
          duration: this.durationSeconds,
          blockDuration: this.blockSeconds,
        });
      }
      try {
        const result = await this.memoryLimiter.consume(key);
        return {
          allowed: true,
          limit: this.limit,
          totalHits: result.consumedPoints,
          retryAfterSeconds: 0,
          resetSeconds: Math.max(1, Math.ceil(result.msBeforeNext / 1_000)),
        };
      } catch (memoryRejected) {
        if (memoryRejected instanceof RateLimiterRes) {
          return this.blockedDecision(memoryRejected);
        }
        throw memoryRejected;
      }
    }
  }

  private blockedDecision(rejected: RateLimiterRes): RateLimitDecision {
    const seconds = Math.max(1, Math.ceil(rejected.msBeforeNext / 1_000));
    return {
      allowed: false,
      limit: this.limit,
      totalHits: Math.max(rejected.consumedPoints, this.limit + 1),
      retryAfterSeconds: seconds,
      resetSeconds: seconds,
    };
  }

  onModuleDestroy(): void {
    if (this.client.status !== 'end') {
      this.client.disconnect();
    }
  }
}
