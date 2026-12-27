export type UserStatus = 'active' | 'deleted';

/**
 * Unified account. `verifiedLoginEmail` is the only email login identity;
 * `billingEmail` is a separate, non-unique billing attribute and never grants
 * login. Telegram-only accounts may have neither email.
 */
export interface User {
  id: string;
  verifiedLoginEmail: string | null;
  billingEmail: string | null;
  status: UserStatus;
}

export interface ExternalIdentity {
  userId: string;
  provider: string;
  subject: string;
  externalNumericId: number | null;
}

function normalizeEmailAddress(email: string): string {
  return email.trim().normalize('NFC').toLowerCase();
}

export function normalizeLoginEmail(email: string): string {
  return normalizeEmailAddress(email);
}

export function normalizeBillingEmail(email: string): string {
  return normalizeEmailAddress(email);
}
