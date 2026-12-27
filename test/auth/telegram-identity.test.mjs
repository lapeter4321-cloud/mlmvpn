import 'reflect-metadata';
import { describe, expect, test } from '@jest/globals';
import { requireTelegramUserId } from '../../dist/auth/oidc-account.linker.js';

const profile = (claims) => ({
  provider: 'telegram',
  subject: 'telegram-subject',
  emailVerified: false,
  claims,
});

describe('Telegram OIDC numeric identity', () => {
  test('accepts the numeric id claim', () => {
    expect(requireTelegramUserId(profile({ id: 1000000001 }))).toBe(1000000001);
  });

  test('accepts a digits-only string id', () => {
    expect(requireTelegramUserId(profile({ id: '1000000001' }))).toBe(1000000001);
  });

  test('refuses a profile without a numeric id', () => {
    expect(() => requireTelegramUserId(profile({}))).toThrow(/numeric user id/);
    expect(() => requireTelegramUserId(profile({ id: 'not-a-number' }))).toThrow(
      /numeric user id/,
    );
    expect(() => requireTelegramUserId(profile({ id: 0 }))).toThrow(
      /numeric user id/,
    );
  });
});
