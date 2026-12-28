export type LavaCurrency = 'RUB' | 'USD' | 'EUR';
export type LavaPaymentProvider =
  | 'SMART_GLOCAL'
  | 'UNLIMINT'
  | 'PAYPAL'
  | 'PAY2ME';
export type LavaPaymentMethod = 'CARD' | 'SBP' | 'PAYPAL' | 'PIX';
export type LavaBuyerLanguage = 'EN' | 'RU' | 'ES';
export type LavaPeriodicity =
  | 'ONE_TIME'
  | 'MONTHLY'
  | 'PERIOD_90_DAYS'
  | 'PERIOD_180_DAYS'
  | 'PERIOD_YEAR';

export type LavaPaymentIntentType = 'ONE_TIME' | 'SUBSCRIPTION' | 'UNKNOWN';
export type LavaPaymentIntentStatus =
  | 'NEW'
  | 'PENDING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'UNKNOWN';
export type LavaSubscriptionStatus =
  | 'ACTIVE'
  | 'CANCELLED'
  | 'FAILED'
  | 'EXPIRED'
  | 'UNKNOWN';
export type LavaRenewalStatus =
  | 'PENDING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'UNKNOWN';

export type LavaErrorKind =
  | 'configuration'
  | 'validation'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'unavailable'
  | 'network'
  | 'invalid_response';

export interface LavaError {
  kind: LavaErrorKind;
  message: string;
  code: string | null;
  httpStatus: number | null;
  details: unknown;
  retryAfterSeconds: number | null;
}

export type LavaCallResult<T> =
  | { status: 'success'; data: T }
  | { status: 'rejected'; error: LavaError }
  | { status: 'unknown'; error: LavaError };

/**
 * CreateInvoiceV3Request. `amount` is Lava's request amount (major currency
 * units), not the internal ledger's amount_minor. The internal-to-provider
 * conversion belongs to the billing use case.
 */
export interface LavaCreateInvoiceRequest {
  email?: string;
  offerId: string;
  currency: LavaCurrency;
  paymentProvider?: LavaPaymentProvider;
  paymentMethod?: LavaPaymentMethod;
  buyerLanguage?: LavaBuyerLanguage;
  periodicity?: LavaPeriodicity;
  clientUtm?: string;
  amount?: number;
  promoCode?: string;
  fullName?: string;
  walletId?: string;
  successful_return_url?: string;
  failure_return_url?: string;
  cancel_return_url?: string;
}

export interface LavaPaymentIntent {
  id: string;
  type: LavaPaymentIntentType;
  status: LavaPaymentIntentStatus;
  subscriptionId: string | null;
  amount: number | null;
  amountTotal: number | null;
  currency: string | null;
  paymentUrl: string | null;
  createdAt: string | null;
  processedAt: string | null;
}

export interface LavaRenewal {
  id: string;
  subscriptionId: string | null;
  status: LavaRenewalStatus;
  amount: number | null;
  currency: string | null;
  attempts: number | null;
  createdAt: string | null;
  processedAt: string | null;
}

export interface LavaSubscription {
  id: string;
  firstPaymentIntentId: string | null;
  status: LavaSubscriptionStatus;
  accessEndsAt: string | null;
}

export interface LavaCancelSubscriptionData {
  /**
   * Present when Lava returned a subscription object. A 2xx/204 without a
   * body can only confirm that the cancellation request was accepted, not
   * that the subscription has already reached CANCELLED.
   */
  subscription: LavaSubscription | null;
}

export interface LavaClientOptions {
  apiKey: string;
  baseUrl: string;
  timeoutMs?: number;
  maxReadAttempts?: number;
  retryBaseDelayMs?: number;
  maxRetryDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (delayMs: number) => Promise<void>;
}
