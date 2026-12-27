import process from 'node:process';
import type {
  AuthenticationModuleForRootOptions,
  AuthenticationStorageContract,
} from '@nestjs/authentication';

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
 * M0-04 spike configuration. Final web/app origins and the deployed domain are
 * chosen in M0-10; until then API_BASE_URL is the placeholder public URL.
 */
export function authModuleOptions(): AuthenticationModuleForRootOptions {
  const apiBaseUrl = process.env.API_BASE_URL ?? 'http://127.0.0.1:3000';
  const telegramClientId = process.env.TELEGRAM_OIDC_CLIENT_ID;
  const telegramClientSecret = process.env.TELEGRAM_OIDC_CLIENT_SECRET;

  if (!telegramClientId || !telegramClientSecret) {
    throw new Error(
      'Telegram OIDC test client credentials are required for the M0-04 auth spike',
    );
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
