import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { afterEach, describe, expect, test } from '@jest/globals';
import { authModuleOptions } from '../../dist/auth/auth.config.js';

const previous = new Map();

function setEnv(values) {
  for (const [key, value] of Object.entries(values)) {
    if (!previous.has(key)) {
      previous.set(key, process.env[key]);
    }
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

afterEach(() => {
  for (const [key, value] of previous) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  previous.clear();
});

describe('M1-03 Telegram OIDC configuration', () => {
  test('fails closed without Telegram client credentials', () => {
    setEnv({
      TELEGRAM_OIDC_CLIENT_ID: undefined,
      TELEGRAM_OIDC_CLIENT_SECRET: undefined,
    });
    expect(() => authModuleOptions()).toThrow(/TELEGRAM_OIDC/);
  });

  test('configures the Telegram provider and callback from env', () => {
    const clientSecret = randomUUID();
    setEnv({
      API_BASE_URL: 'https://localhost:8443',
      AUTH_TRUSTED_ORIGINS: 'https://localhost:8443',
      TELEGRAM_OIDC_CLIENT_ID: 'telegram-client',
      TELEGRAM_OIDC_CLIENT_SECRET: clientSecret,
      TELEGRAM_OIDC_ISSUER: 'https://issuer.example',
    });

    const options = authModuleOptions();
    expect(options.oidc?.callbackUrl).toBe(
      'https://localhost:8443/auth/oidc/:provider/callback',
    );
    expect(options.oidc?.providers?.telegram).toMatchObject({
      issuer: 'https://issuer.example',
      clientId: 'telegram-client',
      clientSecret,
    });
  });
});
