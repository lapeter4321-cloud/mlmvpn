import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEnv } from '../dist/config/env.js';

const validEnv = {
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL: 'postgresql://mlmvpn:mlmvpn@localhost:5433/mlmvpn',
  VALKEY_URL: 'redis://localhost:6380',
  AUTH_SECRET: '0123456789abcdef0123456789abcdef',
};

test('loads and coerces a valid environment', () => {
  const env = loadEnv(validEnv);
  assert.equal(env.NODE_ENV, 'test');
  assert.equal(env.PORT, 3000);
  assert.equal(env.DATABASE_URL, validEnv.DATABASE_URL);
});

test('rejects an environment without a database URL', () => {
  const incomplete = { ...validEnv };
  delete incomplete.DATABASE_URL;
  assert.throws(() => loadEnv(incomplete), /DATABASE_URL/);
});

test('rejects a short auth secret', () => {
  assert.throws(() => loadEnv({ ...validEnv, AUTH_SECRET: 'too-short' }), /AUTH_SECRET/);
});

test('rejects an invalid Valkey URL', () => {
  assert.throws(() => loadEnv({ ...validEnv, VALKEY_URL: 'not-a-url' }), /VALKEY_URL/);
});
