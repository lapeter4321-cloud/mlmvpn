import { setTimeout as sleepTimer } from 'node:timers/promises';
import type {
  LavaAmountTotal,
  LavaCallResult,
  LavaCancelSubscriptionData,
  LavaClientOptions,
  LavaContractStatus,
  LavaCreateInvoiceData,
  LavaCreateInvoiceRequest,
  LavaError,
  LavaMoney,
  LavaPage,
  LavaPaymentIntent,
  LavaPaymentIntentStatus,
  LavaPaymentIntentType,
  LavaRenewal,
  LavaRenewalAttempts,
  LavaRenewalStatus,
  LavaSubscription,
  LavaSubscriptionStatus,
} from './lava.types.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_READ_ATTEMPTS = 3;
const DEFAULT_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_MAX_RETRY_DELAY_MS = 30_000;
const MAX_ERROR_BODY_CHARS = 500;

interface LavaHttpResponse {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
}

type LavaHttpOutcome =
  | { ok: true; response: LavaHttpResponse }
  | { ok: false; error: LavaError; retryable: boolean };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

function normalizePaymentIntentStatus(value: unknown): LavaPaymentIntentStatus {
  switch (asString(value)?.toUpperCase()) {
    case 'NEW':
      return 'NEW';
    case 'PENDING':
      return 'PENDING';
    case 'COMPLETED':
      return 'COMPLETED';
    case 'FAILED':
      return 'FAILED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'UNKNOWN';
  }
}

function normalizeContractStatus(value: unknown): LavaContractStatus {
  switch (asString(value)?.toLowerCase()) {
    case 'new':
      return 'NEW';
    case 'in-progress':
      return 'IN_PROGRESS';
    case 'completed':
      return 'COMPLETED';
    case 'failed':
      return 'FAILED';
    case 'cancelled':
      return 'CANCELLED';
    case 'subscription-active':
      return 'SUBSCRIPTION_ACTIVE';
    case 'subscription-expired':
      return 'SUBSCRIPTION_EXPIRED';
    case 'subscription-cancelled':
      return 'SUBSCRIPTION_CANCELLED';
    case 'subscription-failed':
      return 'SUBSCRIPTION_FAILED';
    default:
      return 'UNKNOWN';
  }
}

function normalizePaymentIntentType(value: unknown): LavaPaymentIntentType {
  switch (asString(value)?.toUpperCase()) {
    case 'ONE_TIME':
      return 'ONE_TIME';
    case 'SUBSCRIPTION':
      return 'SUBSCRIPTION';
    default:
      return 'UNKNOWN';
  }
}

function normalizeSubscriptionStatus(value: unknown): LavaSubscriptionStatus {
  switch (asString(value)?.toUpperCase()) {
    case 'ACTIVE':
      return 'ACTIVE';
    case 'CANCELLED':
    case 'CANCELED':
      return 'CANCELLED';
    case 'FAILED':
      return 'FAILED';
    default:
      return 'UNKNOWN';
  }
}

function normalizeRenewalStatus(value: unknown): LavaRenewalStatus {
  switch (asString(value)?.toUpperCase()) {
    case 'NEW':
      return 'NEW';
    case 'PENDING':
      return 'PENDING';
    case 'RETRYING':
      return 'RETRYING';
    case 'COMPLETED':
      return 'COMPLETED';
    case 'FAILED':
      return 'FAILED';
    case 'CANCELLED':
      return 'CANCELLED';
    default:
      return 'UNKNOWN';
  }
}

function normalizeMoney(value: unknown): LavaMoney | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    currency: asString(value.currency),
    original: asNumber(value.original),
    discount: asNumber(value.discount),
    total: asNumber(value.total),
    fee: asNumber(value.fee),
    net: asNumber(value.net),
    feePayer: asString(value.feePayer),
  };
}

function normalizeAmountTotal(value: unknown): LavaAmountTotal | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    currency: asString(value.currency),
    amount: asNumber(value.amount),
  };
}

function normalizeCreateInvoice(value: unknown): LavaCreateInvoiceData | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = asString(value.id);
  if (!id) {
    return null;
  }
  return {
    id,
    status: normalizeContractStatus(value.status),
    amountTotal: normalizeAmountTotal(value.amountTotal),
    paymentUrl: asString(value.paymentUrl),
  };
}

function normalizePaymentIntent(value: unknown): LavaPaymentIntent | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = asString(value.id);
  if (!id) {
    return null;
  }
  const buyer = isRecord(value.buyer) ? value.buyer : null;
  const product = isRecord(value.product) ? value.product : null;
  const offer =
    product && isRecord(product.offer) ? product.offer : null;
  return {
    id,
    type: normalizePaymentIntentType(value.type),
    status: normalizePaymentIntentStatus(value.status),
    subscriptionId: asString(value.subscriptionId),
    amount: normalizeMoney(value.amount),
    buyerEmail: buyer ? asString(buyer.email) : null,
    productOfferId: offer ? asString(offer.id) : null,
    productType: product ? asString(product.type) : null,
    createdAt: asString(value.createdAt),
    processedAt: asString(value.processedAt),
  };
}

function normalizePage<T>(
  value: unknown,
  normalize: (item: unknown) => T | null,
): LavaPage<T> | null {
  if (!isRecord(value) || !Array.isArray(value.data)) {
    return null;
  }
  const data: T[] = [];
  for (const item of value.data) {
    const normalized = normalize(item);
    if (!normalized) {
      return null;
    }
    data.push(normalized);
  }
  return { data, hasMore: value.hasMore === true };
}

function normalizeRenewalAttempts(value: unknown): LavaRenewalAttempts | null {
  if (!isRecord(value)) {
    return null;
  }
  return {
    count: asNumber(value.count),
    max: asNumber(value.max),
    nextAttemptAt: asString(value.nextAttemptAt),
  };
}

function normalizeRenewal(value: unknown): LavaRenewal | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = asString(value.id);
  if (!id) {
    return null;
  }
  return {
    id,
    subscriptionId: asString(value.subscriptionId),
    status: normalizeRenewalStatus(value.status),
    amount: normalizeMoney(value.amount),
    attempts: normalizeRenewalAttempts(value.attempts),
    createdAt: asString(value.createdAt),
    processedAt: asString(value.processedAt),
  };
}

function normalizeSubscription(value: unknown): LavaSubscription | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = asString(value.id);
  if (!id) {
    return null;
  }
  return {
    id,
    firstPaymentIntentId: asString(value.firstPaymentIntentId),
    status: normalizeSubscriptionStatus(value.status),
    amount: normalizeMoney(value.amount),
    nextChargeAt: asString(value.nextChargeAt),
    cancelledAt: asString(value.cancelledAt),
    accessEndsAt: asString(value.accessEndsAt),
    terminatedAt: asString(value.terminatedAt),
  };
}

function compactRequest(
  request: LavaCreateInvoiceRequest,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(request)) {
    if (value !== undefined) {
      payload[key] = value;
    }
  }
  return payload;
}

/**
 * Thin Lava Public API 1.24.0 client.
 *
 * POST /api/v3/invoice and DELETE /api/v2/subscriptions/{id} are never retried:
 * on a timeout, transport failure, 5xx or malformed 2xx the caller receives
 * `unknown`. Reconciliation must resolve that outcome before a new attempt.
 * GET reads are safe to retry on 429/5xx/transport failures with bounded
 * attempts and Retry-After support.
 */
export class LavaClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxReadAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (delayMs: number) => Promise<void>;

  constructor(options: LavaClientOptions) {
    this.apiKey = options.apiKey.trim();
    new URL(options.baseUrl);
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxReadAttempts = options.maxReadAttempts ?? DEFAULT_MAX_READ_ATTEMPTS;
    this.retryBaseDelayMs =
      options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    this.maxRetryDelayMs =
      options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep =
      options.sleep ??
      ((delayMs) => sleepTimer(delayMs).then(() => undefined));
  }

  async createInvoice(
    request: LavaCreateInvoiceRequest,
  ): Promise<LavaCallResult<LavaCreateInvoiceData>> {
    if (!this.apiKey) {
      return {
        status: 'rejected',
        error: this.configurationError('LAVA_API_KEY is not configured'),
      };
    }
    if (!request.offerId || !request.currency) {
      return {
        status: 'rejected',
        error: this.invalidRequestError(
          'offerId and currency are required to create a Lava invoice',
        ),
      };
    }

    const outcome = await this.requestOnce(
      'POST',
      '/api/v3/invoice',
      compactRequest(request),
    );
    if (!outcome.ok) {
      return { status: 'unknown', error: outcome.error };
    }
    const response = outcome.response;
    if (isSuccess(response.status)) {
      const invoice = normalizeCreateInvoice(response.json);
      if (!invoice) {
        return {
          status: 'unknown',
          error: this.invalidResponseError(
            'Lava invoice response has no id',
            response.status,
          ),
        };
      }
      return { status: 'success', data: invoice };
    }
    return this.httpFailureAsResult(response);
  }

  async getPaymentIntent(
    id: string,
  ): Promise<LavaCallResult<LavaPaymentIntent>> {
    return this.getRead(
      `/api/v1/payment-intents/${encodeURIComponent(id)}`,
      normalizePaymentIntent,
    );
  }

  async searchPaymentIntents(
    query: string,
    startingAfter?: string,
  ): Promise<LavaCallResult<LavaPage<LavaPaymentIntent>>> {
    const search = query.trim();
    if (!search) {
      return {
        status: 'rejected',
        error: this.invalidRequestError(
          'Payment intent search query is required',
        ),
      };
    }
    const params = new URLSearchParams();
    params.set('query', search);
    params.set('limit', '50');
    if (startingAfter) {
      params.set('startingAfter', startingAfter);
    }
    return this.getRead(
      `/api/v1/payment-intents/search?${params.toString()}`,
      (value) => normalizePage(value, normalizePaymentIntent),
    );
  }

  async getRenewal(id: string): Promise<LavaCallResult<LavaRenewal>> {
    return this.getRead(
      `/api/v1/renewals/${encodeURIComponent(id)}`,
      normalizeRenewal,
    );
  }

  async listRenewals(
    options: {
      subscriptionId?: string;
      limit?: number;
      startingAfter?: string;
    } = {},
  ): Promise<LavaCallResult<LavaPage<LavaRenewal>>> {
    const params = new URLSearchParams();
    if (options.subscriptionId) {
      params.set('subscriptionId', options.subscriptionId);
    }
    params.set(
      'limit',
      String(Math.max(1, Math.min(options.limit ?? 50, 100))),
    );
    if (options.startingAfter) {
      params.set('startingAfter', options.startingAfter);
    }
    return this.getRead(
      `/api/v1/renewals?${params.toString()}`,
      (value) => normalizePage(value, normalizeRenewal),
    );
  }

  async getSubscription(
    id: string,
  ): Promise<LavaCallResult<LavaSubscription>> {
    return this.getRead(
      `/api/v2/subscriptions/${encodeURIComponent(id)}`,
      normalizeSubscription,
    );
  }

  async cancelSubscription(
    id: string,
  ): Promise<LavaCallResult<LavaCancelSubscriptionData>> {
    if (!this.apiKey) {
      return {
        status: 'rejected',
        error: this.configurationError('LAVA_API_KEY is not configured'),
      };
    }
    const outcome = await this.requestOnce(
      'DELETE',
      `/api/v2/subscriptions/${encodeURIComponent(id)}`,
    );
    if (!outcome.ok) {
      return { status: 'unknown', error: outcome.error };
    }
    const response = outcome.response;
    if (!isSuccess(response.status)) {
      return this.httpFailureAsResult(response);
    }
    if (response.status === 204 || response.text.trim() === '') {
      return { status: 'success', data: { subscription: null } };
    }
    return {
      status: 'success',
      data: { subscription: normalizeSubscription(response.json) },
    };
  }

  private async getRead<T>(
    path: string,
    normalize: (value: unknown) => T | null,
  ): Promise<LavaCallResult<T>> {
    if (!this.apiKey) {
      return {
        status: 'rejected',
        error: this.configurationError('LAVA_API_KEY is not configured'),
      };
    }

    for (let attempt = 1; attempt <= this.maxReadAttempts; attempt += 1) {
      const outcome = await this.requestOnce('GET', path);
      if (!outcome.ok) {
        if (outcome.retryable && attempt < this.maxReadAttempts) {
          await this.retryDelay(attempt, outcome.error.retryAfterSeconds);
          continue;
        }
        return { status: 'unknown', error: outcome.error };
      }

      const response = outcome.response;
      if (isSuccess(response.status)) {
        const data = normalize(response.json);
        if (data === null) {
          return {
            status: 'unknown',
            error: this.invalidResponseError(
              'Lava read response does not match the expected object',
              response.status,
            ),
          };
        }
        return { status: 'success', data };
      }

      const retryable =
        response.status === 429 || isServerError(response.status);
      if (retryable && attempt < this.maxReadAttempts) {
        const error = this.errorFromResponse(response);
        await this.retryDelay(attempt, error.retryAfterSeconds);
        continue;
      }
      return this.httpFailureAsResult(response);
    }

    return {
      status: 'unknown',
      error: this.configurationError('Lava read retry loop exhausted'),
    };
  }

  private async requestOnce(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: Record<string, unknown>,
  ): Promise<LavaHttpOutcome> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-Api-Key': this.apiKey,
      'User-Agent': 'mlmvpn-lava-adapter/1.0',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    try {
      const init: RequestInit = {
        method,
        headers,
        signal: controller.signal,
        redirect: 'manual',
      };
      if (body !== undefined) {
        init.body = JSON.stringify(body);
      }
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, init);
      const text = await response.text();
      let json: unknown = null;
      if (text.trim() !== '') {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return {
        ok: true,
        response: {
          status: response.status,
          headers: response.headers,
          text,
          json,
        },
      };
    } catch (error) {
      const timedOut = controller.signal.aborted;
      const message = timedOut
        ? `Lava API request timed out after ${this.timeoutMs} ms`
        : error instanceof Error
          ? error.message
          : 'Lava API transport error';
      return {
        ok: false,
        retryable: true,
        error: {
          kind: 'network',
          message,
          code: null,
          httpStatus: null,
          details: null,
          retryAfterSeconds: null,
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }

  private httpFailureAsResult<T>(
    response: LavaHttpResponse,
  ): LavaCallResult<T> {
    const error = this.errorFromResponse(response);
    if (
      response.status >= 300 &&
      !isClientError(response.status)
    ) {
      return { status: 'unknown', error };
    }
    return { status: 'rejected', error };
  }

  private errorFromResponse(response: LavaHttpResponse): LavaError {
    const record = isRecord(response.json) ? response.json : null;
    const message =
      (record && asString(record.error)) ??
      (record && asString(record.message)) ??
      (response.text.trim() !== ''
        ? response.text.trim().slice(0, MAX_ERROR_BODY_CHARS)
        : `Lava API returned HTTP ${response.status}`);
    const details = record && 'details' in record ? record.details : null;
    return {
      kind: this.kindForStatus(response.status),
      message,
      code: record && typeof record.code === 'string' ? record.code : null,
      httpStatus: response.status,
      details,
      retryAfterSeconds: this.parseRetryAfter(response.headers),
    };
  }

  private kindForStatus(status: number): LavaError['kind'] {
    if (status === 400 || status === 422) {
      return 'validation';
    }
    if (status === 401) {
      return 'unauthorized';
    }
    if (status === 403) {
      return 'forbidden';
    }
    if (status === 404) {
      return 'not_found';
    }
    if (status === 409) {
      return 'conflict';
    }
    if (status === 429) {
      return 'rate_limited';
    }
    return 'unavailable';
  }

  private parseRetryAfter(headers: Headers): number | null {
    const raw = headers.get('retry-after');
    if (!raw) {
      return null;
    }
    const seconds = Number(raw.trim());
    if (Number.isFinite(seconds) && seconds >= 0) {
      return seconds;
    }
    const date = Date.parse(raw);
    if (!Number.isFinite(date)) {
      return null;
    }
    return Math.max(0, (date - Date.now()) / 1000);
  }

  private async retryDelay(
    attempt: number,
    retryAfterSeconds: number | null,
  ): Promise<void> {
    const retryDelayMs =
      retryAfterSeconds !== null
        ? retryAfterSeconds * 1000
        : this.retryBaseDelayMs * 2 ** (attempt - 1);
    const delayMs = Math.min(Math.max(0, retryDelayMs), this.maxRetryDelayMs);
    if (delayMs > 0) {
      await this.sleep(delayMs);
    }
  }

  private invalidRequestError(message: string): LavaError {
    return {
      kind: 'validation',
      message,
      code: null,
      httpStatus: null,
      details: null,
      retryAfterSeconds: null,
    };
  }

  private configurationError(message: string): LavaError {
    return {
      kind: 'configuration',
      message,
      code: null,
      httpStatus: null,
      details: null,
      retryAfterSeconds: null,
    };
  }

  private invalidResponseError(
    message: string,
    httpStatus: number | null,
  ): LavaError {
    return {
      kind: 'invalid_response',
      message,
      code: null,
      httpStatus,
      details: null,
      retryAfterSeconds: null,
    };
  }
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

function isServerError(status: number): boolean {
  return status >= 500 && status <= 599;
}

function isClientError(status: number): boolean {
  return status >= 400 && status <= 499;
}
