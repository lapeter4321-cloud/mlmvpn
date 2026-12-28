import { describe, expect, test } from '@jest/globals';
import {
  checkConfig,
  runPreflight,
} from '../../scripts/staging/lava-preflight.mjs';

const validEnv = {
  API_BASE_URL: 'https://staging.example.test',
  LAVA_API_KEY: 'lava-test-key',
  LAVA_API_BASE_URL: 'https://gate.lava.top',
  LAVA_OFFER_ID_ONE_TIME: 'offer-one',
  LAVA_OFFER_ID_RECURRING: 'offer-recurring',
  LAVA_WEBHOOK_AUTH: 'whsec_first,whsec_second',
  LAVA_TARIFF_PRICE_MINOR: '30000',
  LAVA_TARIFF_CURRENCY: 'RUB',
  AUTH_TRUSTED_ORIGINS: 'https://staging.example.test',
};

function fakeFetch(products) {
  const calls = [];
  const impl = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/health')) {
      return { ok: true, status: 200, json: async () => ({ status: 'ok' }) };
    }
    if (String(url).includes('/api/v2/products')) {
      return {
        ok: true,
        status: 200,
        json: async () => products,
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { impl, calls };
}

describe('Lava preflight — M3-11', () => {
  test('accepts complete public staging configuration and offers', async () => {
    const products = {
      items: [
        {
          type: 'PRODUCT',
          data: {
            offers: [
              {
                id: 'offer-one',
                prices: [
                  { currency: 'RUB', amount: 300, periodicity: 'ONE_TIME' },
                ],
              },
              {
                id: 'offer-recurring',
                prices: [
                  { currency: 'RUB', amount: 300, periodicity: 'MONTHLY' },
                ],
              },
            ],
          },
        },
      ],
      nextPage: null,
    };
    const fake = fakeFetch(products);
    const result = await runPreflight(validEnv, { fetchImpl: fake.impl });
    expect(result.issues).toEqual([]);
    expect(result.checks.map((check) => check.status)).toEqual(['ok', 'ok']);
    expect(fake.calls).toEqual([
      'https://staging.example.test/health',
      'https://gate.lava.top/api/v2/products',
    ]);
    expect(result.warnings.some((warning) => warning.includes('/webhooks/lava'))).toBe(true);
  });

  test('offline mode reports missing webhook, offers and public HTTPS', () => {
    const result = checkConfig({
      ...validEnv,
      API_BASE_URL: 'http://127.0.0.1:3000',
      LAVA_OFFER_ID_ONE_TIME: '',
      LAVA_OFFER_ID_RECURRING: '',
      LAVA_WEBHOOK_AUTH: '',
    });
    expect(result.issues).toEqual(
      expect.arrayContaining([
        'API_BASE_URL must be public HTTPS',
        'API_BASE_URL host is not public staging',
        'LAVA_WEBHOOK_AUTH is missing',
        'LAVA_OFFER_ID_ONE_TIME is missing (create the one-time Lava offer)',
        'LAVA_OFFER_ID_RECURRING is missing (create the recurring Lava offer)',
      ]),
    );
  });

  test('rejects bracketed loopback, private and unspecified API hosts', () => {
    for (const apiUrl of [
      'https://[::1]:8443',
      'https://127.0.0.2',
      'https://10.0.0.5',
      'https://172.20.1.5',
      'https://192.168.1.5',
      'https://169.254.1.5',
      'https://0.0.0.0',
    ]) {
      const result = checkConfig({ ...validEnv, API_BASE_URL: apiUrl });
      expect(result.issues).toContain('API_BASE_URL host is not public staging');
    }
    expect(
      checkConfig({
        ...validEnv,
        API_BASE_URL: 'https://198.51.100.10',
      }).issues,
    ).not.toContain('API_BASE_URL host is not public staging');
  });

  test('reports offer price or periodicity mismatch', async () => {
    const products = {
      items: [
        {
          type: 'PRODUCT',
          data: {
            offers: [
              {
                id: 'offer-one',
                prices: [
                  { currency: 'RUB', amount: 299, periodicity: 'ONE_TIME' },
                ],
              },
              {
                id: 'offer-recurring',
                prices: [
                  { currency: 'RUB', amount: 300, periodicity: 'ONE_TIME' },
                ],
              },
            ],
          },
        },
      ],
      nextPage: null,
    };
    const result = await runPreflight(validEnv, {
      fetchImpl: fakeFetch(products).impl,
    });
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining('no 300 RUB price'),
        expect.stringContaining('periodicity is ONE_TIME, expected MONTHLY'),
      ]),
    );
  });
});
