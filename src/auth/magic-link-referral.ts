import { AsyncLocalStorage } from 'node:async_hooks';
import process from 'node:process';

export const MAGIC_LINK_REFERRAL_COOKIE =
  process.env.NODE_ENV === 'production'
    ? '__Host-mlmvpn_referral'
    : 'mlmvpn_referral';
export const MAGIC_LINK_REFERRAL_TTL_MS = 15 * 60 * 1000;

const storage = new AsyncLocalStorage<string | undefined>();

export interface ReferralCookieRequest {
  headers: { cookie?: string };
}

export interface ReferralCookieResponse {
  cookie(
    name: string,
    value: string,
    options?: Record<string, unknown>,
  ): void;
  clearCookie(name: string, options?: Record<string, unknown>): void;
}

export function runWithMagicLinkReferralHandle<T>(
  handle: string | undefined,
  callback: () => T,
): T {
  return storage.run(handle, callback);
}

export function currentMagicLinkReferralHandle(): string | undefined {
  return storage.getStore();
}

export function readMagicLinkReferralHandle(
  request: ReferralCookieRequest,
): string | undefined {
  const header = request.headers.cookie;
  if (!header) {
    return undefined;
  }
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1 || part.slice(0, index).trim() !== MAGIC_LINK_REFERRAL_COOKIE) {
      continue;
    }
    const value = part.slice(index + 1).trim();
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}

export function setMagicLinkReferralHandle(
  response: ReferralCookieResponse,
  handle: string,
): void {
  response.cookie(MAGIC_LINK_REFERRAL_COOKIE, handle, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: MAGIC_LINK_REFERRAL_TTL_MS,
  });
}

export function clearMagicLinkReferralHandle(
  response: ReferralCookieResponse,
): void {
  response.clearCookie(MAGIC_LINK_REFERRAL_COOKIE, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
  });
}
