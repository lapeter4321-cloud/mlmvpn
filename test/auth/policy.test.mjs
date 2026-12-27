import 'reflect-metadata';
import { describe, expect, test } from '@jest/globals';
import { UserPolicy } from '../../dist/auth/user.policy.js';

describe('authorization policy smoke', () => {
  const policy = new UserPolicy();

  test('allows an active account to read itself', () => {
    expect(
      policy.readSelf({
        id: 'u1',
        verifiedLoginEmail: 'ada@example.com',
        status: 'active',
      }),
    ).toBe(true);
  });

  test('denies a deleted account and a guest', () => {
    expect(
      policy.readSelf({
        id: 'u2',
        verifiedLoginEmail: null,
        status: 'deleted',
      }),
    ).toBe(false);
    expect(policy.readSelf(null)).toBe(false);
  });
});
