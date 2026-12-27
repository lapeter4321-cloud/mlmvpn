import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { StandardSchemaValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthSpikeModule } from '../../../dist/auth/auth-spike.module.js';
import { readTrustedOrigins } from '../../../dist/auth/auth.config.js';

const TEST_ENV = {
  NODE_ENV: 'test',
  VALKEY_URL: 'redis://127.0.0.1:6380',
  AUTH_SECRET: '0123456789abcdef0123456789abcdef',
  API_BASE_URL: 'http://127.0.0.1:3000',
  TELEGRAM_OIDC_CLIENT_ID: 'telegram-test-client',
  TELEGRAM_OIDC_CLIENT_SECRET: randomUUID(),
  AUTH_TRUSTED_ORIGINS: 'https://trusted.example',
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
      imports: [AuthSpikeModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    app.useGlobalPipes(new StandardSchemaValidationPipe());
    app.enableCsrfProtection({ trustedOrigins: readTrustedOrigins() });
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
