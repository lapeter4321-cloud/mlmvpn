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
    expect(env.PORT).toBe(3000);
    expect(env.DATABASE_URL).toBe(validEnv.DATABASE_URL);
  });

  test('rejects an environment without a database URL', () => {
    const incomplete = { ...validEnv };
    delete incomplete.DATABASE_URL;
    expect(() => loadEnv(incomplete)).toThrow(/DATABASE_URL/);
  });

  test('rejects a short auth secret', () => {
    expect(() => loadEnv({ ...validEnv, AUTH_SECRET: 'too-short' })).toThrow(/AUTH_SECRET/);
  });

  test('rejects an invalid Valkey URL', () => {
    expect(() => loadEnv({ ...validEnv, VALKEY_URL: 'not-a-url' })).toThrow(/VALKEY_URL/);
  });
});
