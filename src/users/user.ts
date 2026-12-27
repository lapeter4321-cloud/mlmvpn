export type UserStatus = 'active' | 'deleted';

/**
 * M0-04 spike user. `verifiedLoginEmail` is the verified login address;
 * Telegram-only accounts have none. Billing email and deletion semantics are
 * outside this spike.
 */
export interface User {
  id: string;
  verifiedLoginEmail: string | null;
  status: UserStatus;
}

export interface ExternalIdentity {
  userId: string;
  provider: string;
  subject: string;
  externalNumericId: number | null;
}

export function normalizeLoginEmail(email: string): string {
  return email.trim().normalize('NFC').toLowerCase();
}
