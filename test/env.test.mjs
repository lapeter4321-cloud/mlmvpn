import { describe, expect, test } from '@jest/globals';
import { loadEnv } from '../dist/config/env.js';

const validEnv = {
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL: 'postgresql://mlmvpn:mlmvpn@localhost:5433/mlmvpn',
  VALKEY_URL: 'redis://localhost:6380',
  AUTH_SECRET: '0123456789abcdef0123456789abcdef',
};

describe('loadEnv', () => {
  test('loads and coerces a valid environment', () => {
    const env = loadEnv(validEnv);
    expect(env.NODE_ENV).toBe('test');
    expect(env.HOST).toBe('127.0.0.1');
    expect(env.PORT).toBe(3000);
    expect(env.DATABASE_URL).toBe(validEnv.DATABASE_URL);
  });

  test('accepts an explicit HOST for container binds', () => {
    expect(loadEnv({ ...validEnv, HOST: '0.0.0.0' }).HOST).toBe('0.0.0.0');
  });

  test('rejects an empty HOST', () => {
    expect(() => loadEnv({ ...validEnv, HOST: '   ' })).toThrow(/HOST/);
  });

  test('rejects an environment without a database URL', () => {
    const incomplete = { ...validEnv };
    delete incomplete.DATABASE_URL;
    expect(() => loadEnv(incomplete)).toThrow(/DATABASE_URL/);
  });

  test('rejects a short auth secret', () => {
    expect(() => loadEnv({ ...validEnv, AUTH_SECRET: 'too-short' })).toThrow(/AUTH_SECRET/);
  });

  test('blank Lava offer ids are treated as unset', () => {
    const env = loadEnv({
      ...validEnv,
      LAVA_OFFER_ID_ONE_TIME: '',
      LAVA_OFFER_ID_RECURRING: '   ',
    });
    expect(env.LAVA_OFFER_ID_ONE_TIME).toBeUndefined();
    expect(env.LAVA_OFFER_ID_RECURRING).toBeUndefined();
    expect(env.LAVA_TARIFF_PRICE_MINOR).toBe(30000);
    expect(env.LAVA_TARIFF_CURRENCY).toBe('RUB');
  });

  test('rejects an invalid Valkey URL', () => {
    expect(() => loadEnv({ ...validEnv, VALKEY_URL: 'not-a-url' })).toThrow(/VALKEY_URL/);
  });
});
