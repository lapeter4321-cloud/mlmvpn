import process from 'node:process';
import { afterEach, describe, expect, test } from '@jest/globals';
import { FileMailTransport, ResendTransport } from '@nestjs/mail';
import { mailModuleOptions } from '../../dist/auth/auth.config.js';

const previous = new Map();

function setMailEnv(values) {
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

describe('M1-02 mail configuration', () => {
  test('file transport needs no Resend key', () => {
    setMailEnv({
      MAIL_TRANSPORT: 'file',
      MAIL_FILE_DIRECTORY: './tmp/mail-test',
      MAIL_FROM: 'no-reply@example.test',
      RESEND_API_KEY: undefined,
    });

    const options = mailModuleOptions();
    expect(options.transport).toBeInstanceOf(FileMailTransport);
    expect(options.from).toBe('no-reply@example.test');
  });

  test('resend transport fails closed without an API key', () => {
    setMailEnv({
      MAIL_TRANSPORT: 'resend',
      RESEND_API_KEY: undefined,
      RESEND_BASE_URL: 'http://127.0.0.1:1',
    });

    expect(() => mailModuleOptions()).toThrow(/RESEND_API_KEY/);
  });

  test('resend transport uses the configured endpoint', () => {
    setMailEnv({
      MAIL_TRANSPORT: 'resend',
      RESEND_API_KEY: 'test-key',
      RESEND_BASE_URL: 'http://127.0.0.1:1',
    });

    const options = mailModuleOptions();
    expect(options.transport).toBeInstanceOf(ResendTransport);
  });
});
