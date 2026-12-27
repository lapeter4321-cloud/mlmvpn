import { describe, expect, test } from '@jest/globals';
import { normalizeLoginEmail } from '../../dist/users/user.js';

describe('login email normalization (M0-04 user model)', () => {
  test('trims, lowercases and applies Unicode NFC', () => {
    expect(normalizeLoginEmail('  Ada@Example.COM  ')).toBe('ada@example.com');
    expect(normalizeLoginEmail('e\u0301@example.com')).toBe('é@example.com');
    expect(normalizeLoginEmail('é@example.com')).toBe('é@example.com');
  });

  test('keeps the local part otherwise intact', () => {
    expect(normalizeLoginEmail('First.Last+tag@example.com')).toBe(
      'first.last+tag@example.com',
    );
  });
});
