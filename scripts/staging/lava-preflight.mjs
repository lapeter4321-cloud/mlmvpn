#!/usr/bin/env node
import process from 'node:process';
import { URL, pathToFileURL } from 'node:url';

const EXPECTED_PRICE_MINOR = 30_000;
const EXPECTED_CURRENCY = 'RUB';

function normalized(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function webhookSecrets(env) {
  return normalized(env.LAVA_WEBHOOK_AUTH)
    .split(/[,\s]+/)
    .filter((value) => value.length > 0);
}

function isNonPublicHost(hostname) {
  let host = hostname.toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (host === 'localhost' || host.endsWith('.localhost')) {
    return true;
  }
  if (
    host === '::' ||
    host === '::1' ||
    host === '0:0:0:0:0:0:0:0' ||
    host === '0:0:0:0:0:0:0:1' ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd') ||
    host.startsWith('::ffff:')
  ) {
    return true;
  }
  const octets = host.split('.');
  if (
    octets.length === 4 &&
    octets.every((octet) => /^\d{1,3}$/.test(octet) && Number(octet) <= 255)
  ) {
    const [a, b] = octets.map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  return false;
}

const expectedOffers = [
  {
    key: 'LAVA_OFFER_ID_ONE_TIME',
    periodicity: 'ONE_TIME',
    label: 'one-time',
  },
  {
    key: 'LAVA_OFFER_ID_RECURRING',
    periodicity: 'MONTHLY',
    label: 'recurring',
  },
];

export function checkConfig(env) {
  const issues = [];
  const warnings = [];
  if (!normalized(env.LAVA_API_KEY)) {
    issues.push('LAVA_API_KEY is missing');
  }
  if (!normalized(env.API_BASE_URL)) {
    issues.push('API_BASE_URL is missing');
  } else {
    let api;
    try {
      api = new URL(normalized(env.API_BASE_URL));
    } catch {
      issues.push('API_BASE_URL is not a valid URL');
    }
    if (api) {
      if (api.protocol !== 'https:') {
        issues.push('API_BASE_URL must be public HTTPS');
      }
      if (isNonPublicHost(api.hostname)) {
        issues.push('API_BASE_URL host is not public staging');
      }
    }
  }
  const secrets = webhookSecrets(env);
  if (secrets.length === 0) {
    issues.push('LAVA_WEBHOOK_AUTH is missing');
  } else {
    for (const secret of secrets) {
      if (!secret.startsWith('whsec_')) {
        issues.push('LAVA_WEBHOOK_AUTH must contain whsec_ secrets');
      }
    }
  }
  for (const offer of expectedOffers) {
    if (!normalized(env[offer.key])) {
      issues.push(`${offer.key} is missing (create the ${offer.label} Lava offer)`);
    }
  }
  const price = env.LAVA_TARIFF_PRICE_MINOR
    ? Number(env.LAVA_TARIFF_PRICE_MINOR)
    : EXPECTED_PRICE_MINOR;
  if (!Number.isInteger(price) || price !== EXPECTED_PRICE_MINOR) {
    issues.push('LAVA_TARIFF_PRICE_MINOR must be 30000 (300 RUB)');
  }
  if ((env.LAVA_TARIFF_CURRENCY ?? EXPECTED_CURRENCY) !== EXPECTED_CURRENCY) {
    issues.push('LAVA_TARIFF_CURRENCY must be RUB');
  }
  let lavaBase;
  try {
    lavaBase = new URL(
      normalized(env.LAVA_API_BASE_URL) || 'https://gate.lava.top',
    );
  } catch {
    issues.push('LAVA_API_BASE_URL is invalid');
  }
  if (lavaBase && lavaBase.protocol !== 'https:') {
    issues.push('LAVA_API_BASE_URL must be HTTPS');
  }
  if (!env.AUTH_TRUSTED_ORIGINS) {
    warnings.push('AUTH_TRUSTED_ORIGINS is not set; check CSRF origins');
  }
  return { issues, warnings };
}

async function jsonFrom(fetchImpl, url, init) {
  const response = await fetchImpl(url, {
    ...init,
    signal: globalThis.AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}`);
  }
  return response.json();
}

async function checkOffers(env, fetchImpl) {
  const issues = [];
  const offers = new Map();
  const base = new URL(
    normalized(env.LAVA_API_BASE_URL) || 'https://gate.lava.top',
  );
  let next = new URL('/api/v2/products', base).toString();
  for (let page = 0; page < 20 && next; page += 1) {
    const payload = await jsonFrom(fetchImpl, next, {
      headers: {
        'x-api-key': normalized(env.LAVA_API_KEY),
        accept: 'application/json',
      },
    });
    const items = Array.isArray(payload?.items) ? payload.items : [];
    for (const item of items) {
      const product = item?.data ?? item;
      if (!product || item?.type === 'POST') {
        continue;
      }
      for (const offer of product.offers ?? []) {
        if (typeof offer?.id === 'string') {
          offers.set(offer.id, offer);
        }
      }
    }
    next =
      typeof payload?.nextPage === 'string' && payload.nextPage
        ? new URL(payload.nextPage, base).toString()
        : null;
  }
  for (const expected of expectedOffers) {
    const id = normalized(env[expected.key]);
    if (!id) {
      continue;
    }
    const offer = offers.get(id);
    if (!offer) {
      issues.push(`${expected.key} (${id}) was not found in Lava products`);
      continue;
    }
    const price = (offer.prices ?? []).find(
      (candidate) =>
        candidate?.currency === EXPECTED_CURRENCY &&
        candidate?.amount === EXPECTED_PRICE_MINOR / 100,
    );
    if (!price) {
      issues.push(
        `${expected.label} offer ${id} has no ${EXPECTED_PRICE_MINOR / 100} RUB price`,
      );
      continue;
    }
    if (price.periodicity !== expected.periodicity) {
      issues.push(
        `${expected.label} offer ${id} periodicity is ${price.periodicity ?? 'missing'}, expected ${expected.periodicity}`,
      );
    }
  }
  return { issues, offers };
}

export async function runPreflight(
  env,
  { offline = false, fetchImpl = globalThis.fetch } = {},
) {
  const { issues, warnings } = checkConfig(env);
  const checks = [];
  if (offline) {
    checks.push({ name: 'network checks', status: 'skipped' });
    return { issues, warnings, checks };
  }
  const apiBase = normalized(env.API_BASE_URL).replace(/\/+$/, '');
  try {
    const health = await jsonFrom(fetchImpl, `${apiBase}/health`, {
      headers: { accept: 'application/json' },
    });
    if (health?.status !== 'ok') {
      issues.push('public /health did not return status=ok');
    }
    checks.push({ name: 'public /health', status: 'ok' });
  } catch (error) {
    issues.push(
      `public API /health check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    checks.push({ name: 'public /health', status: 'failed' });
  }
  try {
    const offerCheck = await checkOffers(env, fetchImpl);
    issues.push(...offerCheck.issues);
    checks.push({
      name: 'Lava offers/prices/periodicity',
      status: offerCheck.issues.length === 0 ? 'ok' : 'failed',
      offers: offerCheck.offers.size,
    });
  } catch (error) {
    issues.push(
      `Lava products check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    checks.push({ name: 'Lava offers/prices/periodicity', status: 'failed' });
  }
  if (normalized(env.API_BASE_URL)) {
    warnings.push(
      `Webhook URL to configure in Lava: ${normalized(env.API_BASE_URL).replace(/\/+$/, '')}/webhooks/lava`,
    );
  }
  return { issues, warnings, checks };
}

async function main() {
  const offline = process.argv.includes('--offline');
  const result = await runPreflight(process.env, { offline });
  for (const check of result.checks) {
    process.stdout.write(
      `${check.status === 'ok' ? 'OK' : check.status === 'skipped' ? 'SKIP' : 'FAIL'} ${check.name}\n`,
    );
  }
  for (const warning of result.warnings) {
    process.stdout.write(`WARN ${warning}\n`);
  }
  for (const issue of result.issues) {
    process.stderr.write(`FAIL ${issue}\n`);
  }
  if (result.issues.length > 0) {
    process.stderr.write(
      `\nLava preflight failed (${result.issues.length} issue(s)). M3-07 must not start yet.\n`,
    );
    process.exitCode = 1;
  } else {
    process.stdout.write('\nLava preflight passed.\n');
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main();
}
