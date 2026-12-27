import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { Test } from '@nestjs/testing';
import { ReliabilitySpikeModule } from '../../../dist/reliability/reliability-spike.module.js';

const TEST_AUTH_SECRET = '0123456789abcdef0123456789abcdef';

export async function createReliabilityTestApp({
  databaseUrl,
  valkeyUrl,
  resendBaseUrl,
  relay = 'off',
}) {
  const env = {
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    VALKEY_URL: valkeyUrl,
    AUTH_SECRET: TEST_AUTH_SECRET,
    RESEND_API_KEY: randomUUID(),
    RESEND_BASE_URL: resendBaseUrl,
    RELIABILITY_RELAY: relay,
    RELIABILITY_OUTBOX_RETRY_ATTEMPTS: '2',
    RELIABILITY_OUTBOX_RETRY_BACKOFF_MS: '1',
    RELIABILITY_SWEEP_INTERVAL_MS: '0',
  };
  const previous = {};
  for (const [key, value] of Object.entries(env)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }

  let app;
  const restoreEnv = () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };

  try {
    const moduleRef = await Test.createTestingModule({
      imports: [ReliabilitySpikeModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    await app.init();
  } catch (error) {
    await app?.close().catch(() => {});
    restoreEnv();
    throw error;
  }

  return {
    app,
    async close() {
      await app?.close();
      restoreEnv();
    },
  };
}
