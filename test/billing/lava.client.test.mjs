import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { LavaClient } from '../../dist/billing/lava/lava.client.js';
import { startLavaMock } from './helpers/lava-mock.mjs';

function jsonResponse(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

describe('Lava API client — M3-02 contract (1.24.0)', () => {
  let mock;
  let client;
  let sleeps;

  beforeEach(async () => {
    mock = await startLavaMock();
    sleeps = [];
    client = new LavaClient({
      apiKey: 'lava-test-key',
      baseUrl: mock.url,
      timeoutMs: 150,
      maxReadAttempts: 2,
      retryBaseDelayMs: 0,
      maxRetryDelayMs: 5000,
      sleep: async (delayMs) => {
        sleeps.push(delayMs);
      },
    });
  });

  afterEach(async () => {
    await mock?.stop();
  });

  test('create invoice follows InvoicePaymentParamsResponse (201) and InvoicePaymentParams fields', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 201, {
        id: 'pi_1',
        status: 'new',
        amountTotal: { currency: 'RUB', amount: 120 },
        paymentUrl: 'https://pay.lava.test/pi_1',
      });
    });

    const result = await client.createInvoice({
      email: 'buyer@example.test',
      offerId: 'offer-1',
      currency: 'RUB',
      paymentProvider: 'PAYPAL',
      paymentMethod: 'CARD',
      buyerLanguage: 'RU',
      periodicity: 'ONE_TIME',
      clientUtm: {
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'winter',
      },
      amount: 120,
      promoCode: 'PROMO',
      fullName: 'Buyer',
      walletId: 'wallet-1',
      successful_return_url: 'https://app.example.test/ok',
      failure_return_url: 'https://app.example.test/fail',
      cancel_return_url: 'https://app.example.test/cancel',
    });

    expect(result).toMatchObject({
      status: 'success',
      data: {
        id: 'pi_1',
        status: 'NEW',
        amountTotal: { currency: 'RUB', amount: 120 },
        paymentUrl: 'https://pay.lava.test/pi_1',
      },
    });
    expect(mock.requests).toHaveLength(1);
    const request = mock.requests[0];
    expect(request.method).toBe('POST');
    expect(request.url).toBe('/api/v3/invoice');
    expect(request.headers['x-api-key']).toBe('lava-test-key');
    expect(request.headers.accept).toBe('application/json');
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers['user-agent']).toBe('mlmvpn-lava-adapter/1.0');
    expect(request.body).toEqual({
      email: 'buyer@example.test',
      offerId: 'offer-1',
      currency: 'RUB',
      paymentProvider: 'PAYPAL',
      paymentMethod: 'CARD',
      buyerLanguage: 'RU',
      periodicity: 'ONE_TIME',
      clientUtm: {
        utm_source: 'google',
        utm_medium: 'cpc',
        utm_campaign: 'winter',
      },
      amount: 120,
      promoCode: 'PROMO',
      fullName: 'Buyer',
      walletId: 'wallet-1',
      successful_return_url: 'https://app.example.test/ok',
      failure_return_url: 'https://app.example.test/fail',
      cancel_return_url: 'https://app.example.test/cancel',
    });
  });

  test('create invoice accepts nullable paymentUrl and maps subscription contract status', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 201, {
        id: 'pi_free',
        status: 'subscription-active',
        amountTotal: { currency: 'USD', amount: 0 },
        paymentUrl: null,
      });
    });
    const result = await client.createInvoice({
      offerId: 'offer-1',
      currency: 'USD',
    });
    expect(result).toMatchObject({
      status: 'success',
      data: {
        id: 'pi_free',
        status: 'SUBSCRIPTION_ACTIVE',
        amountTotal: { currency: 'USD', amount: 0 },
        paymentUrl: null,
      },
    });
  });

  test('create invoice does not blindly retry a 5xx and returns unknown', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 503, { error: 'unavailable' });
    });
    const result = await client.createInvoice({
      offerId: 'offer-1',
      currency: 'RUB',
    });
    expect(result).toMatchObject({
      status: 'unknown',
      error: { kind: 'unavailable', httpStatus: 503 },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('create invoice 429 is a rejected rate_limit and is not retried', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(
        res,
        429,
        { error: 'Too many requests' },
        { 'retry-after': '2' },
      );
    });
    const result = await client.createInvoice({
      offerId: 'offer-1',
      currency: 'RUB',
    });
    expect(result).toMatchObject({
      status: 'rejected',
      error: { kind: 'rate_limited', retryAfterSeconds: 2 },
    });
    expect(mock.requests).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  test('create invoice 3xx is unknown and is not retried', async () => {
    mock.setHandler(({ res }) => {
      res.writeHead(302, { location: 'https://elsewhere.example.test' });
      res.end();
    });
    const result = await client.createInvoice({
      offerId: 'offer-1',
      currency: 'RUB',
    });
    expect(result).toMatchObject({ status: 'unknown' });
    expect(mock.requests).toHaveLength(1);
  });

  test('create invoice timeout returns unknown and is not retried', async () => {
    mock.setHandler(() => {});
    const result = await client.createInvoice({
      offerId: 'offer-1',
      currency: 'RUB',
    });
    expect(result).toMatchObject({
      status: 'unknown',
      error: { kind: 'network' },
    });
    expect(result.error.message).toContain('timed out');
    expect(mock.requests).toHaveLength(1);
  });

  test('create invoice 2xx without id is unknown, not success', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 201, {
        status: 'new',
        amountTotal: { currency: 'RUB', amount: 120 },
        paymentUrl: 'https://pay.lava.test/missing-id',
      });
    });
    const result = await client.createInvoice({
      offerId: 'offer-1',
      currency: 'RUB',
    });
    expect(result).toMatchObject({
      status: 'unknown',
      error: { kind: 'invalid_response' },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('create invoice non-JSON 2xx is unknown, not success', async () => {
    mock.setHandler(({ res }) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('not-json');
    });
    const result = await client.createInvoice({
      offerId: 'offer-1',
      currency: 'RUB',
    });
    expect(result).toMatchObject({
      status: 'unknown',
      error: { kind: 'invalid_response' },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('provider validation ErrorResponse is normalized without retry', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 400, {
        error: 'Invalid input fields',
        details: { amount: 'For USD, amount must be between 5 and 10000' },
        timestamp: '2026-12-28T10:00:00.000Z',
      });
    });
    const result = await client.createInvoice({
      offerId: 'offer-1',
      currency: 'USD',
      amount: 1,
    });
    expect(result).toMatchObject({
      status: 'rejected',
      error: {
        kind: 'validation',
        httpStatus: 400,
        code: null,
        details: {
          amount: 'For USD, amount must be between 5 and 10000',
        },
      },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('provider authentication errors are normalized and not retried', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 401, { error: 'Unauthorized' });
    });
    const result = await client.getPaymentIntent('pi_1');
    expect(result).toMatchObject({
      status: 'rejected',
      error: { kind: 'unauthorized', httpStatus: 401 },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('payment intent read retries 503 with Retry-After and returns nested amount', async () => {
    let calls = 0;
    mock.setHandler(({ res }) => {
      calls += 1;
      if (calls === 1) {
        jsonResponse(res, 503, { error: 'try later' }, { 'retry-after': '2' });
        return;
      }
      jsonResponse(res, 200, {
        id: 'pi_get',
        type: 'SUBSCRIPTION',
        status: 'COMPLETED',
        amount: {
          currency: 'RUB',
          total: 120,
          fee: 6,
          net: 114,
          feePayer: 'AUTHOR',
        },
        subscriptionId: 'sub_1',
        createdAt: '2026-01-01T00:00:00.000Z',
        processedAt: '2026-01-01T00:01:00.000Z',
      });
    });

    const result = await client.getPaymentIntent('pi get');
    expect(result).toMatchObject({
      status: 'success',
      data: {
        id: 'pi_get',
        type: 'SUBSCRIPTION',
        status: 'COMPLETED',
        subscriptionId: 'sub_1',
        amount: {
          currency: 'RUB',
          total: 120,
          fee: 6,
          net: 114,
          feePayer: 'AUTHOR',
        },
        processedAt: '2026-01-01T00:01:00.000Z',
      },
    });
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[0].method).toBe('GET');
    expect(mock.requests[0].url).toBe('/api/v1/payment-intents/pi%20get');
    expect(sleeps).toEqual([2000]);
  });

  test('read 429 retries are bounded and the final result is rate_limited', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(
        res,
        429,
        { error: 'Too many requests' },
        { 'retry-after': '0' },
      );
    });
    const result = await client.getSubscription('sub_1');
    expect(result).toMatchObject({
      status: 'rejected',
      error: { kind: 'rate_limited' },
    });
    expect(mock.requests).toHaveLength(2);
  });

  test('malformed payment intent read 2xx is unknown and not retried', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 200, { type: 'ONE_TIME', status: 'NEW' });
    });
    const result = await client.getPaymentIntent('pi_1');
    expect(result).toMatchObject({
      status: 'unknown',
      error: { kind: 'invalid_response' },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('renewal and subscription reads are contract-faithful', async () => {
    mock.setHandler(({ req, res }) => {
      if (req.url === '/api/v1/renewals/rn_1') {
        jsonResponse(res, 200, {
          id: 'rn_1',
          subscriptionId: 'sub_1',
          status: 'RETRYING',
          amount: {
            currency: 'RUB',
            total: 150,
            fee: 7,
            net: 143,
            feePayer: 'AUTHOR',
          },
          attempts: {
            count: 1,
            max: 3,
            nextAttemptAt: '2027-01-01T09:00:00.000Z',
          },
          createdAt: '2027-01-01T00:00:00.000Z',
        });
        return;
      }
      if (req.url === '/api/v2/subscriptions/sub_1') {
        jsonResponse(res, 200, {
          id: 'sub_1',
          firstPaymentIntentId: 'pi_1',
          status: 'ACTIVE',
          amount: { currency: 'RUB', total: 120 },
          cancelledAt: '2026-12-10T14:22:31.000Z',
          accessEndsAt: '2027-01-01T09:30:00.000Z',
        });
        return;
      }
      jsonResponse(res, 404, { error: 'not found' });
    });

    const renewal = await client.getRenewal('rn_1');
    expect(renewal).toMatchObject({
      status: 'success',
      data: {
        id: 'rn_1',
        subscriptionId: 'sub_1',
        status: 'RETRYING',
        amount: {
          currency: 'RUB',
          total: 150,
          fee: 7,
          net: 143,
          feePayer: 'AUTHOR',
        },
        attempts: {
          count: 1,
          max: 3,
          nextAttemptAt: '2027-01-01T09:00:00.000Z',
        },
      },
    });
    const subscription = await client.getSubscription('sub_1');
    expect(subscription).toMatchObject({
      status: 'success',
      data: {
        id: 'sub_1',
        firstPaymentIntentId: 'pi_1',
        status: 'ACTIVE',
        amount: { currency: 'RUB', total: 120 },
        cancelledAt: '2026-12-10T14:22:31.000Z',
        accessEndsAt: '2027-01-01T09:30:00.000Z',
      },
    });
  });

  test('subscription read 404 is a rejected not_found result', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 404, { error: 'not found' });
    });
    const result = await client.getSubscription('missing');
    expect(result).toMatchObject({
      status: 'rejected',
      error: { kind: 'not_found', httpStatus: 404 },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('cancel subscription uses DELETE and treats documented 204 as accepted', async () => {
    mock.setHandler(({ res }) => {
      res.writeHead(204);
      res.end();
    });
    const result = await client.cancelSubscription('sub_1');
    expect(result).toEqual({ status: 'success', data: { subscription: null } });
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0].method).toBe('DELETE');
    expect(mock.requests[0].url).toBe('/api/v2/subscriptions/sub_1');
    expect(mock.requests[0].bodyText).toBe('');
  });

  test('cancel subscription 5xx is unknown and not retried', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 500, { error: 'internal' });
    });
    const result = await client.cancelSubscription('sub_1');
    expect(result).toMatchObject({
      status: 'unknown',
      error: { kind: 'unavailable', httpStatus: 500 },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('cancel subscription timeout is unknown and not retried', async () => {
    mock.setHandler(() => {});
    const result = await client.cancelSubscription('sub_1');
    expect(result).toMatchObject({
      status: 'unknown',
      error: { kind: 'network' },
    });
    expect(mock.requests).toHaveLength(1);
  });

  test('missing API key is a configuration rejection without an HTTP call', async () => {
    const unconfigured = new LavaClient({
      apiKey: '',
      baseUrl: mock.url,
    });
    await expect(
      unconfigured.createInvoice({ offerId: 'offer-1', currency: 'RUB' }),
    ).resolves.toMatchObject({
      status: 'rejected',
      error: { kind: 'configuration' },
    });
    await expect(unconfigured.getSubscription('sub_1')).resolves.toMatchObject(
      {
        status: 'rejected',
        error: { kind: 'configuration' },
      },
    );
    await expect(unconfigured.cancelSubscription('sub_1')).resolves.toMatchObject(
      {
        status: 'rejected',
        error: { kind: 'configuration' },
      },
    );
    expect(mock.requests).toHaveLength(0);
  });

  test('payment intent search and renewal list normalize paging and correlation fields', async () => {
    mock.setHandler(({ req, res }) => {
      if (req.url.startsWith('/api/v1/payment-intents/search?')) {
        jsonResponse(res, 200, {
          data: [
            {
              id: 'pi_search',
              type: 'ONE_TIME',
              status: 'COMPLETED',
              subscriptionId: null,
              amount: { currency: 'RUB', total: 120 },
              buyer: { email: 'buyer@example.test' },
              product: {
                type: 'DIGITAL_PRODUCT',
                offer: { id: 'offer-1', name: 'Offer' },
              },
              createdAt: '2026-12-01T00:00:00.000Z',
              processedAt: '2026-12-01T00:01:00.000Z',
            },
          ],
          hasMore: false,
        });
        return;
      }
      if (req.url.startsWith('/api/v1/renewals?')) {
        jsonResponse(res, 200, {
          data: [
            {
              id: 'rn_search',
              subscriptionId: 'sub_1',
              status: 'COMPLETED',
              amount: { currency: 'RUB', total: 150 },
              attempts: { count: 1, max: 3 },
              createdAt: '2026-12-01T00:00:00.000Z',
              processedAt: '2026-12-01T00:01:00.000Z',
            },
          ],
          hasMore: true,
        });
        return;
      }
      jsonResponse(res, 404, { error: 'not found' });
    });

    const search = await client.searchPaymentIntents('buyer+tag@example.test');
    expect(search).toMatchObject({
      status: 'success',
      data: {
        hasMore: false,
        data: [
          {
            id: 'pi_search',
            buyerEmail: 'buyer@example.test',
            productOfferId: 'offer-1',
            productType: 'DIGITAL_PRODUCT',
          },
        ],
      },
    });
    const renewal = await client.listRenewals({
      subscriptionId: 'sub_1',
      limit: 25,
    });
    expect(renewal).toMatchObject({
      status: 'success',
      data: {
        hasMore: true,
        data: [{ id: 'rn_search', subscriptionId: 'sub_1', status: 'COMPLETED' }],
      },
    });
    expect(mock.requests[0].url).toContain(
      '/api/v1/payment-intents/search?query=buyer%2Btag%40example.test',
    );
    expect(mock.requests[1].url).toBe(
      '/api/v1/renewals?subscriptionId=sub_1&limit=25',
    );
  });

  test('search and renewal cursors are passed to Lava', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 200, { data: [], hasMore: false });
    });
    await client.searchPaymentIntents('buyer@example.test', 'pi_prev');
    await client.listRenewals({
      subscriptionId: 'sub_1',
      startingAfter: 'rn_prev',
    });
    expect(mock.requests[0].url).toBe(
      '/api/v1/payment-intents/search?query=buyer%40example.test&limit=50&startingAfter=pi_prev',
    );
    expect(mock.requests[1].url).toBe(
      '/api/v1/renewals?subscriptionId=sub_1&limit=50&startingAfter=rn_prev',
    );
  });

  test('invalid request is rejected locally without an HTTP call', async () => {
    const result = await client.createInvoice({
      offerId: '',
      currency: 'RUB',
    });
    expect(result).toMatchObject({
      status: 'rejected',
      error: { kind: 'validation' },
    });
    expect(mock.requests).toHaveLength(0);
  });
});
