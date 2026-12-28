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

export interface LavaClientUtm {
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_term?: string | null;
  utm_content?: string | null;
}

export type LavaPaymentIntentType = 'ONE_TIME' | 'SUBSCRIPTION' | 'UNKNOWN';
export type LavaPaymentIntentStatus =
  | 'NEW'
  | 'PENDING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'UNKNOWN';
export type LavaContractStatus =
  | 'NEW'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'SUBSCRIPTION_ACTIVE'
  | 'SUBSCRIPTION_EXPIRED'
  | 'SUBSCRIPTION_CANCELLED'
  | 'SUBSCRIPTION_FAILED'
  | 'UNKNOWN';
export type LavaSubscriptionStatus = 'ACTIVE' | 'CANCELLED' | 'FAILED' | 'UNKNOWN';
export type LavaRenewalStatus =
  | 'NEW'
  | 'PENDING'
  | 'RETRYING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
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
 * CreateInvoiceV3Request. `amount` is Lava's request amount in major currency
 * units, not the internal ledger's amount_minor. Internal-to-provider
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
  clientUtm?: LavaClientUtm;
  amount?: number;
  promoCode?: string;
  fullName?: string;
  walletId?: string;
  successful_return_url?: string;
  failure_return_url?: string;
  cancel_return_url?: string;
}

export interface LavaMoney {
  currency: string | null;
  original: number | null;
  discount: number | null;
  total: number | null;
  fee: number | null;
  net: number | null;
  feePayer: string | null;
}

export interface LavaAmountTotal {
  currency: string | null;
  amount: number | null;
}

/**
 * POST /api/v3/invoice returns InvoicePaymentParamsResponse, not a payment
 * intent object. Its id is the payment intent id; paymentUrl is empty for
 * free products.
 */
export interface LavaCreateInvoiceData {
  id: string;
  status: LavaContractStatus;
  amountTotal: LavaAmountTotal | null;
  paymentUrl: string | null;
}

export interface LavaPaymentIntent {
  id: string;
  type: LavaPaymentIntentType;
  status: LavaPaymentIntentStatus;
  subscriptionId: string | null;
  amount: LavaMoney | null;
  buyerEmail: string | null;
  productOfferId: string | null;
  productType: string | null;
  createdAt: string | null;
  processedAt: string | null;
}

export interface LavaPage<T> {
  data: T[];
  hasMore: boolean;
}

export interface LavaRenewalAttempts {
  count: number | null;
  max: number | null;
  nextAttemptAt: string | null;
}

export interface LavaRenewal {
  id: string;
  subscriptionId: string | null;
  status: LavaRenewalStatus;
  amount: LavaMoney | null;
  attempts: LavaRenewalAttempts | null;
  createdAt: string | null;
  processedAt: string | null;
}

export interface LavaSubscription {
  id: string;
  firstPaymentIntentId: string | null;
  status: LavaSubscriptionStatus;
  amount: LavaMoney | null;
  nextChargeAt: string | null;
  cancelledAt: string | null;
  accessEndsAt: string | null;
  terminatedAt: string | null;
}

export interface LavaCancelSubscriptionData {
  /**
   * DELETE /api/v2/subscriptions/{id} is documented as 204 without a body.
   * The caller must confirm the final state through GET /api/v2/subscriptions
   * or webhook events; GET can lag cancellation by up to a minute.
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
