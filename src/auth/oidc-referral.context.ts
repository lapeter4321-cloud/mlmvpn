import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage<string | undefined>();

/**
 * Carries the OIDC state into OidcAccountResolver.resolveUser() so only the
 * registration callback can consume a pending referral token. The state is
 * already part of the OIDC transaction; it is never used as proof of identity.
 */
export function runWithOidcReferralState<T>(
  state: string | undefined,
  callback: () => T,
): T {
  return storage.run(state, callback);
}

export function currentOidcReferralState(): string | undefined {
  return storage.getStore();
}
