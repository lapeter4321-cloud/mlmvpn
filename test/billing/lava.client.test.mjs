import { afterEach, beforeEach, describe, expect, test } from '@jest/globals';
import { LavaClient } from '../../dist/billing/lava/lava.client.js';
import { startLavaMock } from './helpers/lava-mock.mjs';

function jsonResponse(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

describe('Lava API client — M3-02 contract', () => {
  let mock;
  let client;

  beforeEach(async () => {
    mock = await startLavaMock();
    client = new LavaClient({
      apiKey: 'lava-test-key',
      baseUrl: mock.url,
      timeoutMs: 150,
      maxReadAttempts: 2,
      retryBaseDelayMs: 0,
      maxRetryDelayMs: 0,
    });
  });

  afterEach(async () => {
    await mock?.stop();
  });

  test('create invoice sends the confirmed v1.24/v3 request and normalizes the payment intent', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 200, {
        id: 'pi_1',
        type: 'ONE_TIME',
        status: 'NEW',
        amountTotal: 120,
        paymentUrl: 'https://pay.lava.test/pi_1',
        subscriptionId: null,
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
      clientUtm: 'source=test',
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
        type: 'ONE_TIME',
        status: 'NEW',
        amountTotal: 120,
        paymentUrl: 'https://pay.lava.test/pi_1',
        subscriptionId: null,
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
      clientUtm: 'source=test',
      amount: 120,
      promoCode: 'PROMO',
      fullName: 'Buyer',
      walletId: 'wallet-1',
      successful_return_url: 'https://app.example.test/ok',
      failure_return_url: 'https://app.example.test/fail',
      cancel_return_url: 'https://app.example.test/cancel',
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

  test('create invoice malformed 2xx is unknown, not success', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 200, { id: 'pi_1', status: 'NEW' });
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

  test('provider validation errors are normalized without retry', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 400, {
        error: 'Invalid input fields',
        code: 'bad_request',
        details: { amount: 'For USD, amount must be between 5 and 10000' },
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
        code: 'bad_request',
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

  test('payment intent read retries 503 with Retry-After and then succeeds', async () => {
    let calls = 0;
    mock.setHandler(({ res }) => {
      calls += 1;
      if (calls === 1) {
        jsonResponse(res, 503, { error: 'try later' }, { 'retry-after': '0' });
        return;
      }
      jsonResponse(res, 200, {
        id: 'pi_get',
        type: 'SUBSCRIPTION',
        status: 'COMPLETED',
        amount: 120,
        amountTotal: 120,
        currency: 'RUB',
        subscriptionId: 'sub_1',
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
        amount: 120,
      },
    });
    expect(mock.requests).toHaveLength(2);
    expect(mock.requests[0].method).toBe('GET');
    expect(mock.requests[0].url).toBe('/api/v1/payment-intents/pi%20get');
  });

  test('renewal and subscription reads use v1/v2 endpoints and normalize unknown statuses safely', async () => {
    mock.setHandler(({ req, res }) => {
      if (req.url === '/api/v1/renewals/rn_1') {
        jsonResponse(res, 200, {
          id: 'rn_1',
          subscriptionId: 'sub_1',
          status: 'SUCCESS',
          amount: 150,
          currency: 'RUB',
          attempts: 2,
        });
        return;
      }
      if (req.url === '/api/v2/subscriptions/sub_1') {
        jsonResponse(res, 200, {
          id: 'sub_1',
          firstPaymentIntentId: 'pi_1',
          status: 'CANCELED',
          accessEndsAt: '2027-01-31T00:00:00.000Z',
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
        status: 'SUCCEEDED',
        amount: 150,
        attempts: 2,
      },
    });
    const subscription = await client.getSubscription('sub_1');
    expect(subscription).toMatchObject({
      status: 'success',
      data: {
        id: 'sub_1',
        firstPaymentIntentId: 'pi_1',
        status: 'CANCELLED',
        accessEndsAt: '2027-01-31T00:00:00.000Z',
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

  test('cancel subscription uses DELETE, returns normalized subscription and never retries ambiguity', async () => {
    mock.setHandler(({ res }) => {
      jsonResponse(res, 200, {
        id: 'sub_1',
        firstPaymentIntentId: 'pi_1',
        status: 'CANCELLED',
        accessEndsAt: '2027-01-31T00:00:00.000Z',
      });
    });
    const result = await client.cancelSubscription('sub_1');
    expect(result).toMatchObject({
      status: 'success',
      data: {
        subscription: {
          id: 'sub_1',
          status: 'CANCELLED',
          firstPaymentIntentId: 'pi_1',
        },
      },
    });
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0].method).toBe('DELETE');
    expect(mock.requests[0].url).toBe('/api/v2/subscriptions/sub_1');
    expect(mock.requests[0].bodyText).toBe('');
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
    const result = await unconfigured.createInvoice({
      offerId: 'offer-1',
      currency: 'RUB',
    });
    expect(result).toMatchObject({
      status: 'rejected',
      error: { kind: 'configuration' },
    });
    expect(mock.requests).toHaveLength(0);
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
