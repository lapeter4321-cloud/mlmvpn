import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { Test } from '@nestjs/testing';
import { InMemoryMailTransport, MailTransport } from '@nestjs/mail';
import { AppModule } from '../../../dist/app.module.js';
import { configureApp } from '../../../dist/app.setup.js';
import { LavaClient } from '../../../dist/billing/lava/lava.client.js';
import { FUNDING_FACT_PORT } from '../../../dist/referrals/funding-fact.port.js';

const TEST_ENV = {
  NODE_ENV: 'test',
  VALKEY_URL: 'redis://127.0.0.1:6380',
  AUTH_SECRET: '0123456789abcdef0123456789abcdef',
  API_BASE_URL: 'http://127.0.0.1:3000',
  TELEGRAM_OIDC_CLIENT_ID: 'telegram-test-client',
  TELEGRAM_OIDC_CLIENT_SECRET: randomUUID(),
  AUTH_TRUSTED_ORIGINS: 'https://trusted.example',
  RESEND_API_KEY: randomUUID(),
  MAIL_FROM: 'mlmvpn <no-reply@example.test>',
  OUTBOX_STORE: 'postgres',
  AUTH_RATE_LIMIT_LIMIT: '1000',
};

export async function createAuthTestApp({
  databaseUrl,
  telegramIssuer,
  valkeyUrl,
  rateLimit,
  fundingFactPort,
  lavaClient,
}) {
  const env = {
    ...TEST_ENV,
    DATABASE_URL: databaseUrl,
    TELEGRAM_OIDC_ISSUER: telegramIssuer,
    ...(valkeyUrl ? { VALKEY_URL: valkeyUrl } : {}),
    ...(rateLimit
      ? {
          AUTH_RATE_LIMIT_LIMIT: String(rateLimit.limit),
          AUTH_RATE_LIMIT_TTL_MS: String(rateLimit.ttlMs),
          AUTH_RATE_LIMIT_BLOCK_MS: String(rateLimit.blockMs),
          AUTH_RATE_LIMIT_KEY_PREFIX: rateLimit.keyPrefix,
        }
      : {}),
  };
  const previousEnv = {};
  for (const [key, value] of Object.entries(env)) {
    previousEnv[key] = process.env[key];
    process.env[key] = value;
  }

  let app;
  const mailbox = new InMemoryMailTransport();
  const restoreEnv = () => {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };

  try {
    let builder = Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MailTransport)
      .useValue(mailbox);
    if (fundingFactPort) {
      builder = builder
        .overrideProvider(FUNDING_FACT_PORT)
        .useValue(fundingFactPort);
    }
    if (lavaClient) {
      builder = builder.overrideProvider(LavaClient).useValue(lavaClient);
    }
    const moduleRef = await builder.compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    configureApp(app, { swagger: false });
    await app.init();
  } catch (error) {
    await app?.close().catch(() => {});
    restoreEnv();
    throw error;
  }

  return {
    app,
    mailbox,
    async close() {
      await app?.close();
      restoreEnv();
    },
  };
}
