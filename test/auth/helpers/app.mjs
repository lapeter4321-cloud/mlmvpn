import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { Test } from '@nestjs/testing';
import { InMemoryMailTransport, MailTransport } from '@nestjs/mail';
import { AppModule } from '../../../dist/app.module.js';
import { configureApp } from '../../../dist/app.setup.js';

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
};

export async function createAuthTestApp({ databaseUrl, telegramIssuer }) {
  const env = {
    ...TEST_ENV,
    DATABASE_URL: databaseUrl,
    TELEGRAM_OIDC_ISSUER: telegramIssuer,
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
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(MailTransport)
      .useValue(mailbox)
      .compile();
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
