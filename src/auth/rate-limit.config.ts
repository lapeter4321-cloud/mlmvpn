import process from 'node:process';
import { loadEnv } from '../config/env.js';

export interface AuthRateLimitConfig {
  limit: number;
  ttlMs: number;
  blockMs: number;
  keyPrefix: string;
}

export function readAuthRateLimitConfig(
  source: NodeJS.ProcessEnv = process.env,
): AuthRateLimitConfig {
  const env = loadEnv(source);
  return {
    limit: env.AUTH_RATE_LIMIT_LIMIT,
    ttlMs: env.AUTH_RATE_LIMIT_TTL_MS,
    blockMs: env.AUTH_RATE_LIMIT_BLOCK_MS,
    keyPrefix: env.AUTH_RATE_LIMIT_KEY_PREFIX,
  };
}
