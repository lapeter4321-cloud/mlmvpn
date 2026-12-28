import process from 'node:process';
import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().max(65535).default(3000),
  API_BASE_URL: z.url().optional(),
  DATABASE_URL: z.url(),
  VALKEY_URL: z.url(),
  AUTH_SECRET: z.string().min(16),
  CYV_API_BASE_URL: z.url().optional(),
  CYV_API_KEY: z.string().optional(),
  LAVA_API_KEY: z.string().optional(),
  LAVA_API_BASE_URL: z.url().default('https://gate.lava.top'),
  LAVA_API_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(100)
    .max(60_000)
    .default(10_000),
  LAVA_WEBHOOK_AUTH: z.string().optional(),
  LAVA_OFFER_ID_ONE_TIME: z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().trim().min(1).optional(),
  ),
  LAVA_OFFER_ID_RECURRING: z.preprocess(
    (value) =>
      typeof value === 'string' && value.trim() === '' ? undefined : value,
    z.string().trim().min(1).optional(),
  ),
  LAVA_TARIFF_PRICE_MINOR: z.coerce
    .number()
    .int()
    .positive()
    .default(30_000),
  LAVA_TARIFF_CURRENCY: z.enum(['RUB', 'USD', 'EUR']).default('RUB'),
  TELEGRAM_BOT_TOKEN: z.string().optional(),
  TELEGRAM_OIDC_CLIENT_ID: z.string().optional(),
  TELEGRAM_OIDC_CLIENT_SECRET: z.string().optional(),
  TELEGRAM_OIDC_ISSUER: z.url().optional(),
  AUTH_TRUSTED_ORIGINS: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
  RESEND_BASE_URL: z.url().optional(),
  MAIL_FROM: z.string().trim().min(1).optional(),
  MAIL_TRANSPORT: z.enum(['resend', 'file']).default('resend'),
  MAIL_FILE_DIRECTORY: z.string().trim().min(1).optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(1),
  AUTH_RATE_LIMIT_LIMIT: z.coerce.number().int().min(1).max(10_000).default(60),
  AUTH_RATE_LIMIT_TTL_MS: z.coerce.number().int().min(1_000).max(86_400_000).default(60_000),
  AUTH_RATE_LIMIT_BLOCK_MS: z.coerce.number().int().min(0).max(86_400_000).default(60_000),
  AUTH_RATE_LIMIT_KEY_PREFIX: z.string().trim().min(1).default('mlmvpn:auth'),
});

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  return envSchema.parse(source);
}
