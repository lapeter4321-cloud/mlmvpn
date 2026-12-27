import process from 'node:process';
import type { ConnectionOptions, RedisOptions } from 'bullmq';

export interface ReliabilityConfig {
  relayEnabled: boolean;
  outboxRetryAttempts: number;
  outboxRetryBackoffMs: number;
  sweepIntervalMs: number;
  inboxRetentionDays: number;
  deadLetterRetentionDays: number;
  mailFrom: string;
  resendApiKey: string;
  resendBaseUrl: string | undefined;
}

function integer(
  name: string,
  raw: string | undefined,
  fallback: number,
  { min, max }: { min: number; max: number },
): number {
  if (raw === undefined || raw.length === 0) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

export function readReliabilityConfig(
  env: NodeJS.ProcessEnv = process.env,
): ReliabilityConfig {
  const resendApiKey = env.RESEND_API_KEY?.trim();
  if (!resendApiKey) {
    throw new Error('RESEND_API_KEY is required for the reliability mail spike');
  }
  return {
    relayEnabled: env.RELIABILITY_RELAY !== 'off',
    outboxRetryAttempts: integer(
      'RELIABILITY_OUTBOX_RETRY_ATTEMPTS',
      env.RELIABILITY_OUTBOX_RETRY_ATTEMPTS,
      20,
      { min: 1, max: 100 },
    ),
    outboxRetryBackoffMs: integer(
      'RELIABILITY_OUTBOX_RETRY_BACKOFF_MS',
      env.RELIABILITY_OUTBOX_RETRY_BACKOFF_MS,
      1_000,
      { min: 0, max: 3_600_000 },
    ),
    sweepIntervalMs: integer(
      'RELIABILITY_SWEEP_INTERVAL_MS',
      env.RELIABILITY_SWEEP_INTERVAL_MS,
      3_600_000,
      { min: 0, max: 86_400_000 },
    ),
    inboxRetentionDays: integer(
      'RELIABILITY_INBOX_RETENTION_DAYS',
      env.RELIABILITY_INBOX_RETENTION_DAYS,
      30,
      { min: 1, max: 3650 },
    ),
    deadLetterRetentionDays: integer(
      'RELIABILITY_DEAD_LETTER_RETENTION_DAYS',
      env.RELIABILITY_DEAD_LETTER_RETENTION_DAYS,
      14,
      { min: 1, max: 3650 },
    ),
    mailFrom: env.MAIL_FROM?.trim() || 'mlmvpn <no-reply@example.test>',
    resendApiKey,
    resendBaseUrl: env.RESEND_BASE_URL?.trim() || undefined,
  };
}

export function readValkeyConnection(
  env: NodeJS.ProcessEnv = process.env,
  { maxRetriesPerRequest }: { maxRetriesPerRequest?: number | null } = {},
): ConnectionOptions {
  const value = env.VALKEY_URL;
  if (!value) {
    throw new Error('VALKEY_URL is required for the reliability spike');
  }
  const url = new URL(value);
  if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') {
    throw new Error('VALKEY_URL must use redis:// or rediss://');
  }
  const database = url.pathname.replace(/^\//, '');
  const db = database ? Number(database) : 0;
  if (!Number.isInteger(db) || db < 0) {
    throw new Error('VALKEY_URL has an invalid database number');
  }
  const options: RedisOptions = {
    host: url.hostname,
    port: url.port ? Number(url.port) : 6379,
    db,
    // BullMQ overrides this to null for blocking worker/queue-event connections.
    // The outbox transport's producer-only queue sets it to 1 to fail fast.
    ...(maxRetriesPerRequest === undefined ? {} : { maxRetriesPerRequest }),
    retryStrategy: (times) => Math.min(times * 100, 1_000),
  };
  if (url.username) {
    options.username = decodeURIComponent(url.username);
  }
  if (url.password) {
    options.password = decodeURIComponent(url.password);
  }
  if (url.protocol === 'rediss:') {
    options.tls = {};
  }
  return options;
}
