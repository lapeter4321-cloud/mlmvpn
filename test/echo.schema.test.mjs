import { describe, expect, test } from '@jest/globals';
import { echoRequestSchema, echoResponseSchema } from '../dist/echo/echo.schema.js';

describe('echoRequestSchema', () => {
  test('accepts a non-empty message', () => {
    expect(echoRequestSchema.parse({ message: 'hello' })).toEqual({ message: 'hello' });
  });

  test('rejects a missing message', () => {
    const result = echoRequestSchema.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['message']);
  });

  test('rejects a non-string message', () => {
    const result = echoRequestSchema.safeParse({ message: 123 });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['message']);
  });

  test('rejects an empty message', () => {
    expect(echoRequestSchema.safeParse({ message: '' }).success).toBe(false);
  });

  test('rejects a message longer than 200 characters', () => {
    expect(echoRequestSchema.safeParse({ message: 'a'.repeat(201) }).success).toBe(false);
  });

  test('rejects unknown properties', () => {
    const result = echoRequestSchema.safeParse({ message: 'hello', extra: true });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/Unrecognized key/);
  });
});

describe('echoResponseSchema', () => {
  test('accepts the echoed message', () => {
    expect(echoResponseSchema.parse({ message: 'hello' })).toEqual({ message: 'hello' });
  });
});
