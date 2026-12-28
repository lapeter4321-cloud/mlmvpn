import 'reflect-metadata';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from '@jest/globals';
import request from 'supertest';
import { DatabaseService } from '../../dist/db/database.service.js';
import { createAuthTestApp } from '../auth/helpers/app.mjs';
import {
  migrateAuthDatabase,
  startAuthDatabase,
  truncateAuthTables,
} from '../auth/helpers/database.mjs';
import { startOidcMock } from '../auth/helpers/oidc-mock.mjs';
import { startAuthValkey } from '../auth/helpers/valkey.mjs';

const SECRET = 'whsec_lava_test_secret';
const SECOND_SECRET = 'whsec_lava_rotated_secret';
const CREATED_AT = '2026-12-28T10:00:00.000Z';

function sign(rawBody, timestamp, secrets) {
  const signatures = secrets.map((secret) =>
    createHmac('sha256', secret)
      .update(Buffer.from(`${timestamp}.`, 'utf8'))
      .update(rawBody)
      .digest('hex'),
  );
  return `t=${timestamp},${signatures.map((value) => `v1=${value}`).join(',')}`;
}

describe('Lava webhook v3 inbox — M3-03', () => {
  let database;
  let valkey;
  let oidc;
  let authApp;
  let server;
  let dbService;
  let previousWebhookSecret;
  let previousNodeEnv;

  beforeAll(async () => {
    previousWebhookSecret = process.env.LAVA_WEBHOOK_AUTH;
    previousNodeEnv = process.env.NODE_ENV;
    process.env.LAVA_WEBHOOK_AUTH = SECRET;
    database = await startAuthDatabase();
    await migrateAuthDatabase(database.url);
    valkey = await startAuthValkey();
    oidc = await startOidcMock();
    authApp = await createAuthTestApp({
      databaseUrl: database.url,
      telegramIssuer: oidc.issuer,
      valkeyUrl: valkey.url,
    });
    server = authApp.app.getHttpServer();
    dbService = authApp.app.get(DatabaseService);
  }, 180_000);

  afterAll(async () => {
    await authApp?.close();
    await valkey?.stop();
    await oidc?.stop();
    await database?.stop();
    if (previousWebhookSecret === undefined) {
      delete process.env.LAVA_WEBHOOK_AUTH;
    } else {
      process.env.LAVA_WEBHOOK_AUTH = previousWebhookSecret;
    }
    if (previousNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = previousNodeEnv;
    }
  }, 120_000);

  beforeEach(async () => {
    await truncateAuthTables(dbService.pool);
    await dbService.pool.query('TRUNCATE TABLE webhook_events');
    process.env.LAVA_WEBHOOK_AUTH = SECRET;
    process.env.NODE_ENV = 'test';
  });

  function makeEvent(overrides = {}) {
    const eventId = overrides.eventId ?? randomUUID();
    const eventType = overrides.eventType ?? 'payment.success';
    const payload = {
      version: 3,
      eventId,
      eventType,
      createdAt: overrides.createdAt ?? CREATED_AT,
      data: {
        object: {
          id: randomUUID(),
          type: 'ONE_TIME',
          status: 'COMPLETED',
          amount: { currency: 'RUB', total: 1000, feePayer: 'AUTHOR' },
          buyer: { email: 'buyer@example.test' },
          product: { type: 'DIGITAL_PRODUCT' },
        },
      },
    };
    return {
      eventId,
      eventType,
      payload,
      raw: JSON.stringify(payload, null, 2),
    };
  }

  async function postWebhook(
    rawBody,
    {
      eventId,
      eventType,
      timestamp = Math.floor(Date.now() / 1000),
      secrets = [SECRET],
      deliveryAttempt = 1,
      https = false,
    } = {},
  ) {
    let req = request(server)
      .post('/webhooks/lava')
      .set('Content-Type', 'application/json')
      .set('User-Agent', 'LavaTop-Webhooks/3')
      .serialize((data) => data)
      .set(
        'Lava-Signature',
        sign(Buffer.from(rawBody), timestamp, secrets),
      );
    if (eventId !== undefined) {
      req = req.set('Lava-Event-Id', eventId);
    }
    if (eventType !== undefined) {
      req = req.set('Lava-Event-Type', eventType);
    }
    if (deliveryAttempt !== undefined) {
      req = req.set('Lava-Delivery-Attempt', String(deliveryAttempt));
    }
    if (https) {
      req = req.set('X-Forwarded-Proto', 'https');
    }
    return req.send(Buffer.from(rawBody));
  }

  async function events() {
    const result = await dbService.pool.query(
      'SELECT * FROM webhook_events ORDER BY received_at',
    );
    return result.rows;
  }

  test('valid signed event is stored in inbox with exact raw body and normalized envelope', async () => {
    const event = makeEvent();
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
      deliveryAttempt: 2,
    });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      duplicate: false,
      status: 'inbox',
      eventId: event.eventId,
    });

    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      provider: 'lava',
      event_id: event.eventId,
      event_type: event.eventType,
      event_version: 3,
      delivery_attempt: 2,
      raw_body: event.raw,
      raw_body_base64: Buffer.from(event.raw, 'utf8').toString('base64'),
      raw_body_sha256: createHash('sha256').update(event.raw).digest('hex'),
      dedupe_key: `lava:event:${event.eventId}`,
      signature_verified: true,
      status: 'inbox',
      quarantine_reason: null,
    });
    expect(rows[0].headers).toMatchObject({
      'lava-event-id': event.eventId,
      'lava-event-type': event.eventType,
      'lava-delivery-attempt': '2',
      'user-agent': 'LavaTop-Webhooks/3',
    });
    expect(rows[0].payload).toMatchObject(event.payload);
    expect(rows[0].normalized_event).toEqual({
      version: 3,
      eventId: event.eventId,
      eventType: event.eventType,
      createdAt: CREATED_AT,
      data: { object: event.payload.data.object },
    });
    expect(rows[0].provider_created_at.toISOString()).toBe(CREATED_AT);
  });

  test('duplicate eventId is acknowledged without a second inbox row', async () => {
    const event = makeEvent();
    const first = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
    });
    const second = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
      timestamp: Math.floor(Date.now() / 1000),
    });
    expect(first.status).toBe(200);
    expect(first.body.duplicate).toBe(false);
    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      duplicate: true,
      status: 'inbox',
      eventId: event.eventId,
    });
    expect(await events()).toHaveLength(1);
  });

  test('invalid signature is rejected and not stored', async () => {
    const event = makeEvent();
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
      secrets: ['whsec_wrong_secret'],
    });
    expect(response.status).toBe(401);
    expect(await events()).toHaveLength(0);
  });

  test('missing signature header is rejected and not stored', async () => {
    const event = makeEvent();
    const response = await request(server)
      .post('/webhooks/lava')
      .set('Content-Type', 'application/json')
      .serialize((data) => data)
      .set('Lava-Event-Id', event.eventId)
      .set('Lava-Event-Type', event.eventType)
      .send(Buffer.from(event.raw));
    expect(response.status).toBe(401);
    expect(await events()).toHaveLength(0);
  });

  test('timestamp older than five minutes is rejected as replay and not stored', async () => {
    const event = makeEvent();
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
      timestamp: Math.floor(Date.now() / 1000) - 301,
    });
    expect(response.status).toBe(401);
    expect(await events()).toHaveLength(0);
  });

  test('valid signature over malformed JSON is quarantined without losing raw body', async () => {
    const raw = '{"version":3,broken';
    const response = await postWebhook(raw, {
      eventId: randomUUID(),
      eventType: 'payment.success',
    });
    expect(response.status).toBe(200);
    expect(response.body.duplicate).toBe(false);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      raw_body: raw,
      status: 'quarantine',
      quarantine_reason: 'invalid_json',
      payload: null,
      normalized_event: null,
      signature_verified: true,
    });
  });

  test('signed payload with NUL in a string is quarantined, not rejected by PostgreSQL JSONB', async () => {
    const event = makeEvent();
    const raw = event.raw.replace(
      '"buyer@example.test"',
      '"a\\u0000b"',
    );
    expect(raw).not.toBe(event.raw);
    const response = await postWebhook(raw, {
      eventId: event.eventId,
      eventType: event.eventType,
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'quarantine',
      quarantine_reason: 'payload_not_jsonb_safe',
      payload: null,
      normalized_event: null,
      raw_body_base64: Buffer.from(raw, 'utf8').toString('base64'),
    });
  });

  test('signed non-UTF-8 body is quarantined with exact raw bytes in base64', async () => {
    const raw = Buffer.from([0xff, 0xfe, 0x7b, 0x7d]);
    const eventId = randomUUID();
    const response = await postWebhook(raw, {
      eventId,
      eventType: 'payment.success',
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      event_id: eventId,
      event_type: 'payment.success',
      status: 'quarantine',
      quarantine_reason: 'invalid_json',
      raw_body: null,
      raw_body_base64: raw.toString('base64'),
    });
  });

  test('out-of-range event version is stored as null and quarantined, not 500', async () => {
    const event = makeEvent();
    const raw = JSON.stringify(
      { ...event.payload, version: 2_147_483_648 },
      null,
      2,
    );
    const response = await postWebhook(raw, {
      eventId: event.eventId,
      eventType: event.eventType,
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'quarantine',
      quarantine_reason: 'invalid_envelope',
      event_version: null,
      raw_body_base64: Buffer.from(raw, 'utf8').toString('base64'),
    });
  });

  test('out-of-range delivery attempt is quarantined with delivery_attempt null, not 500', async () => {
    const event = makeEvent();
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
      deliveryAttempt: 2_147_483_648,
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'quarantine',
      quarantine_reason: 'invalid_delivery_attempt',
      delivery_attempt: null,
    });
  });

  test('events without any eventId are deduplicated by raw-body fingerprint', async () => {
    const event = makeEvent();
    const payloadWithoutId = { ...event.payload };
    delete payloadWithoutId.eventId;
    const raw = JSON.stringify(payloadWithoutId, null, 2);
    const first = await postWebhook(raw, { eventType: event.eventType });
    const second = await postWebhook(raw, { eventType: event.eventType });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ duplicate: false, status: 'quarantine' });
    expect(second.status).toBe(200);
    expect(second.body).toMatchObject({ duplicate: true, status: 'quarantine' });
    const rows = await events();
    expect(rows).toHaveLength(1);
    expect(rows[0].event_id).toBeNull();
    expect(rows[0].dedupe_key).toBe(
      `lava:raw:${createHash('sha256').update(raw).digest('hex')}`,
    );
    expect(rows[0].quarantine_reason).toBe('invalid_envelope');
  });

  test('unknown event type is kept in quarantine with normalized envelope', async () => {
    const event = makeEvent({ eventType: 'future.event.type' });
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows[0]).toMatchObject({
      event_id: event.eventId,
      event_type: 'future.event.type',
      status: 'quarantine',
      quarantine_reason: 'unknown_event_type',
    });
    expect(rows[0].normalized_event.eventType).toBe('future.event.type');
  });

  test('eventId header mismatch is quarantined and keeps the delivered raw body', async () => {
    const event = makeEvent();
    const headerEventId = randomUUID();
    const response = await postWebhook(event.raw, {
      eventId: headerEventId,
      eventType: event.eventType,
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows[0]).toMatchObject({
      event_id: headerEventId,
      status: 'quarantine',
      quarantine_reason: 'event_id_header_mismatch',
      raw_body: event.raw,
    });
  });

  test('missing event type header is quarantined with the body event id/type', async () => {
    const event = makeEvent();
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows[0]).toMatchObject({
      event_id: event.eventId,
      event_type: event.eventType,
      status: 'quarantine',
      quarantine_reason: 'missing_event_type_header',
    });
  });

  test('event type header mismatch is quarantined without losing the signed body', async () => {
    const event = makeEvent();
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: 'payment.failed',
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows[0]).toMatchObject({
      event_id: event.eventId,
      event_type: 'payment.failed',
      status: 'quarantine',
      quarantine_reason: 'event_type_header_mismatch',
      raw_body: event.raw,
    });
  });

  test('missing event headers send a signed event to quarantine with body identifiers', async () => {
    const event = makeEvent();
    const response = await postWebhook(event.raw);
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('quarantine');
    const rows = await events();
    expect(rows[0]).toMatchObject({
      event_id: event.eventId,
      event_type: event.eventType,
      status: 'quarantine',
      quarantine_reason: 'missing_event_id_header',
    });
  });

  test('multiple v1 signatures and a rotated secret list are accepted', async () => {
    process.env.LAVA_WEBHOOK_AUTH = `${SECOND_SECRET},${SECRET}`;
    const event = makeEvent();
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
      secrets: [SECOND_SECRET, SECRET],
    });
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('inbox');
    expect(await events()).toHaveLength(1);
  });

  test('missing webhook secret returns 503 and stores nothing', async () => {
    process.env.LAVA_WEBHOOK_AUTH = '';
    const event = makeEvent();
    const response = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
    });
    expect(response.status).toBe(503);
    expect(await events()).toHaveLength(0);
  });

  test('production requires HTTPS or trusted forwarded proto', async () => {
    process.env.NODE_ENV = 'production';
    const event = makeEvent();
    const plain = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
    });
    expect(plain.status).toBe(403);
    expect(await events()).toHaveLength(0);

    const https = await postWebhook(event.raw, {
      eventId: event.eventId,
      eventType: event.eventType,
      https: true,
    });
    expect(https.status).toBe(200);
    expect(https.body.status).toBe('inbox');
    expect(await events()).toHaveLength(1);
  });
});
