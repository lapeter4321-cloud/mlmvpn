import process from 'node:process';
import type {
  AuthenticationModuleForRootOptions,
  AuthenticationStorageContract,
} from '@nestjs/authentication';
import { FileMailTransport, ResendTransport, type MailModuleOptions } from '@nestjs/mail';

export const AUTH_STORAGE_CONTRACTS: AuthenticationStorageContract[] = [
  'sessions',
  'magicLinks',
  'magicLinkCodes',
  'oidcStates',
];

export function readTrustedOrigins(): string[] {
  return (process.env.AUTH_TRUSTED_ORIGINS ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

/**
 * Production auth configuration. API_BASE_URL, trusted origins and provider
 * credentials come from the validated environment in src/config/env.ts; the
 * module factory reads the same variables directly so tests can point OIDC at
 * a local mock.
 */
export function authModuleOptions(): AuthenticationModuleForRootOptions {
  const apiBaseUrl = process.env.API_BASE_URL ?? 'http://127.0.0.1:3000';
  const telegramClientId = process.env.TELEGRAM_OIDC_CLIENT_ID;
  const telegramClientSecret = process.env.TELEGRAM_OIDC_CLIENT_SECRET;

  if (!telegramClientId || !telegramClientSecret) {
    throw new Error('TELEGRAM_OIDC_CLIENT_ID and TELEGRAM_OIDC_CLIENT_SECRET are required');
  }

  return {
    session: {
      trustedOrigins: readTrustedOrigins(),
    },
    magicLink: {
      url: `${apiBaseUrl}/sign-in/magic`,
      code: true,
    },
    oidc: {
      callbackUrl: `${apiBaseUrl}/auth/oidc/:provider/callback`,
      redirectAfterLogin: '/',
      providers: {
        telegram: {
          issuer:
            process.env.TELEGRAM_OIDC_ISSUER ?? 'https://oauth.telegram.org',
          clientId: telegramClientId,
          clientSecret: telegramClientSecret,
          scopes: ['openid', 'profile'],
        },
      },
    },
  };
}

/**
 * Mail is required for magic links. The raw link is never persisted in the
 * outbox (DEC-0027); Mailer retries are the delivery mechanism used here.
 */
export function mailModuleOptions(): MailModuleOptions {
  const from = process.env.MAIL_FROM?.trim() || 'mlmvpn <no-reply@example.invalid>';
  if (process.env.MAIL_TRANSPORT === 'file') {
    return {
      transport: new FileMailTransport({
        directory: process.env.MAIL_FILE_DIRECTORY?.trim() || './tmp/mail',
      }),
      from,
    };
  }

  const apiKey = process.env.RESEND_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('RESEND_API_KEY is required to send auth email');
  }
  const baseUrl = process.env.RESEND_BASE_URL?.trim();
  return {
    transport: new ResendTransport({
      apiKey,
      ...(baseUrl ? { baseUrl } : {}),
    }),
    from,
  };
}
