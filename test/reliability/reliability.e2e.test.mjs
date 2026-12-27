import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { getQueueToken } from '@nestjs/bullmq';
import { Outbox, OutboxDeadLetters, OutboxRelay } from '@nestjs/outbox';
import { DatabaseService } from '../../dist/db/database.service.js';
import {
  NOTIFICATION_EMAIL_CONSUMER,
  NOTIFICATION_EMAIL_TOPIC,
} from '../../dist/notifications/notification.constants.js';
import {
  RELIABILITY_EFFECT_TOPIC,
  RELIABILITY_QUEUE_NAME,
} from '../../dist/reliability/reliability.constants.js';
import { ReliabilityProducer } from '../../dist/reliability/reliability.producer.js';
import { ReliabilityStatusService } from '../../dist/reliability/reliability-status.service.js';
import { ReliabilitySweeper } from '../../dist/reliability/reliability-sweeper.service.js';
import { reliabilityRequests } from '../../dist/reliability/schema.js';
import { createReliabilityTestApp } from './helpers/app.mjs';
import {
  migrateReliabilityDatabase,
  startReliabilityDatabase,
  truncateOutboxTables,
  truncateReliabilityTables,
} from './helpers/database.mjs';
import { startResendMock } from './helpers/resend-mock.mjs';
import { startReliabilityValkey } from './helpers/valkey.mjs';
import { ValkeyProxy } from './helpers/valkey-proxy.mjs';

jest.setTimeout(60_000);

async function waitFor(check, { timeoutMs = 10_000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) {
      return value;
    }
    await sleep(intervalMs);
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

function rowToMessage(row) {
  return {
    id: row.id,
    topic: row.topic,
    payload: row.payload,
    headers: row.headers,
    key: row.key,
    createdAt: Number(row.created_at),
    availableAt: Number(row.available_at),
    attempts: row.attempts,
    lastError: row.last_error,
  };
}

describe('M0-05 reliability spike: outbox, BullMQ, mail', () => {
  let database;
  let valkey;
  let proxy;
  let resend;
  let testApp;
  let app;
  let dbService;
  let queue;
  let relay;
  let deadLetters;
  let outbox;
  let producer;
  let status;
  let sweeper;

  beforeAll(async () => {
    database = await startReliabilityDatabase();
    await migrateReliabilityDatabase(database.url);
    valkey = await startReliabilityValkey();
    proxy = new ValkeyProxy(valkey.host, valkey.port);
    await proxy.start();
    resend = await startResendMock();
    testApp = await createReliabilityTestApp({
      databaseUrl: database.url,
      valkeyUrl: `redis://127.0.0.1:${proxy.port}`,
      resendBaseUrl: resend.baseUrl,
    });
    app = testApp.app;
    dbService = app.get(DatabaseService);
    queue = app.get(getQueueToken(RELIABILITY_QUEUE_NAME));
    relay = app.get(OutboxRelay);
    deadLetters = app.get(OutboxDeadLetters);
    outbox = app.get(Outbox);
    producer = app.get(ReliabilityProducer);
    status = app.get(ReliabilityStatusService);
    sweeper = app.get(ReliabilitySweeper);
  }, 180_000);

  afterAll(async () => {
    await testApp?.close();
    await resend?.stop();
    await proxy?.stop();
    await valkey?.stop();
    await database?.stop();
  }, 120_000);

  beforeEach(async () => {
    resend.clear();
    await waitFor(async () => (await queue.getActiveCount()) === 0, {
      timeoutMs: 5_000,
      intervalMs: 25,
    });
    await queue.obliterate({ force: true });
    await truncateReliabilityTables(dbService.pool);
    await truncateOutboxTables(dbService.pool);
  });

  const countEffects = async () =>
    (await dbService.pool.query('SELECT count(*)::int AS count FROM reliability_effects'))
      .rows[0].count;

  const countOutbox = async () =>
    (await dbService.pool.query('SELECT count(*)::int AS count FROM nest_outbox.messages'))
      .rows[0].count;

  const getOutboxRow = async (id) => {
    const result = await dbService.pool.query(
      `SELECT id, topic, payload, headers, key, created_at, available_at, attempts, last_error
         FROM nest_outbox.messages WHERE id = $1`,
      [id],
    );
    return result.rows[0];
  };

  const waitForJobState = async (jobId, expected = ['completed']) =>
    waitFor(async () => {
      const job = await queue.getJob(jobId);
      if (!job) {
        return false;
      }
      const state = await job.getState();
      return expected.includes(state) ? state : false;
    });

  test('an event and its business row commit in one transaction; rollback removes both', async () => {
    const probe = await producer.createEffect('committed');
    expect(probe.messageId).toBeTruthy();

    const requests = await dbService.pool.query(
      'SELECT id FROM reliability_requests WHERE id = $1',
      [probe.requestId],
    );
    expect(requests.rowCount).toBe(1);

    const message = await getOutboxRow(probe.messageId);
    expect(message.topic).toBe(RELIABILITY_EFFECT_TOPIC);
    expect(message.payload).toEqual({
      requestId: probe.requestId,
      label: 'committed',
    });
    expect(await countOutbox()).toBe(1);

    await expect(
      dbService.db.transaction(async (tx) => {
        await tx
          .insert(reliabilityRequests)
          .values({ label: 'rolled-back' });
        await outbox.add(tx, {
          topic: RELIABILITY_EFFECT_TOPIC,
          payload: { label: 'rolled-back' },
        });
        throw new Error('force rollback');
      }),
    ).rejects.toThrow('force rollback');

    const rolledBack = await dbService.pool.query(
      'SELECT count(*)::int AS count FROM reliability_requests WHERE label = $1',
      ['rolled-back'],
    );
    expect(rolledBack.rows[0].count).toBe(0);
    expect(await countOutbox()).toBe(1);
  });

  test('outbox publishes a BullMQ job with jobId = outbox message id; consumer effect is exactly once', async () => {
    const probe = await producer.createEffect('bullmq-effect');
    const run = await relay.runOnce();
    expect(run.published).toBe(1);

    const job = await queue.getJob(probe.messageId);
    expect(job).toBeTruthy();
    expect(job.id).toBe(probe.messageId);
    expect(job.name).toBe(RELIABILITY_EFFECT_TOPIC);

    await waitForJobState(probe.messageId);
    await waitFor(async () => (await countEffects()) === 1);

    const effectRows = await dbService.pool.query(
      'SELECT message_id, topic, payload FROM reliability_effects WHERE message_id = $1',
      [probe.messageId],
    );
    expect(effectRows.rowCount).toBe(1);
    expect(effectRows.rows[0]).toMatchObject({
      message_id: probe.messageId,
      topic: RELIABILITY_EFFECT_TOPIC,
    });

    const snapshot = await status.snapshot();
    expect(snapshot.outbox.pending).toBe(0);
    expect(snapshot.outbox.deadLetters).toBe(0);
    expect(snapshot.bullmq.completed).toBeGreaterThanOrEqual(1);
  });

  test('mail is sent through the outbox by a local handler using ResendTransport', async () => {
    const probe = await producer.createEmail('mail', {
      to: 'ada@example.test',
      subject: 'Reliability spike mail',
      name: 'Ada',
    });

    const run = await relay.runOnce();
    expect(run.published).toBe(1);
    expect(resend.requests).toHaveLength(1);

    const request = resend.requests[0];
    expect(request.headers['idempotency-key']).toBe(probe.messageId);
    expect(request.body.to).toEqual(['ada@example.test']);
    expect(request.body.subject).toBe('Reliability spike mail');
    expect(request.body.html).toContain('Ada');
    expect(await queue.getJob(probe.messageId)).toBeUndefined();

    const receipt = await dbService.pool.query(
      `SELECT count(*)::int AS count
         FROM nest_outbox.inbox
        WHERE consumer = $1 AND message_id = $2`,
      [NOTIFICATION_EMAIL_CONSUMER, probe.messageId],
    );
    expect(receipt.rows[0].count).toBe(1);
    expect(await countOutbox()).toBe(0);
  });

  test('a permanent Resend failure dead-letters the mail outbox message without retrying', async () => {
    resend.setFailure({
      status: 422,
      name: 'invalid_idempotent_request',
      message: 'test permanent refusal',
    });
    const probe = await producer.createEmail('mail-failure', {
      to: 'ada@example.test',
      subject: 'Permanent failure',
      name: 'Ada',
    });

    const run = await relay.runOnce();
    expect(run.deadLettered).toBe(1);
    expect(resend.requests).toHaveLength(1);

    const letters = await deadLetters.list({ topic: NOTIFICATION_EMAIL_TOPIC });
    const letter = letters.find((entry) => entry.id === probe.messageId);
    expect(letter).toMatchObject({ reason: 'rejected', attempts: 1 });

    const snapshot = await status.snapshot();
    expect(snapshot.outbox.deadLetters).toBe(1);
    expect(snapshot.deadLetters.some((entry) => entry.id === probe.messageId)).toBe(
      true,
    );
  });

  test('relay crash after publish: existing BullMQ job deduplicates; replay after deletion is stopped by the DB inbox', async () => {
    const probe = await producer.createEffect('crash-and-replay');
    const message = rowToMessage(await getOutboxRow(probe.messageId));

    // Simulate a relay that published the job and then died before marking the row.
    await queue.add(message.topic, message, { jobId: message.id });
    await waitForJobState(message.id);
    await waitFor(async () => (await countEffects()) === 1);

    const run = await relay.runOnce();
    expect(run.published).toBe(1);
    expect(await countOutbox()).toBe(0);

    const completed = await queue.getJob(message.id);
    expect(completed).toBeTruthy();
    await completed.remove();

    // The broker no longer remembers the id: this replay must be absorbed by the DB inbox.
    await queue.add(message.topic, message, { jobId: message.id });
    await waitForJobState(message.id);
    await sleep(50);

    expect(await countEffects()).toBe(1);
    expect(await countOutbox()).toBe(0);
  });

  test('two BullMQ consumers process duplicate deliveries without a second effect', async () => {
    const second = await createReliabilityTestApp({
      databaseUrl: database.url,
      valkeyUrl: `redis://127.0.0.1:${proxy.port}`,
      resendBaseUrl: resend.baseUrl,
    });
    try {
      await waitFor(async () => (await queue.getWorkersCount()) >= 2, {
        timeoutMs: 15_000,
        intervalMs: 100,
      });

      const messageId = randomUUID();
      const message = {
        id: messageId,
        topic: RELIABILITY_EFFECT_TOPIC,
        payload: { label: 'concurrent-consumers' },
        headers: {},
        key: null,
        createdAt: Date.now(),
        availableAt: Date.now(),
        attempts: 0,
        lastError: null,
      };
      const jobIds = [`dup-a-${messageId}`, `dup-b-${messageId}`];
      await Promise.all(
        jobIds.map((jobId) =>
          queue.add(message.topic, message, { jobId }),
        ),
      );

      await waitFor(async () => (await countEffects()) === 1);
      await waitForJobState(jobIds[0]);
      await waitForJobState(jobIds[1]);
      await sleep(50);

      const effectsForMessage = await dbService.pool.query(
        'SELECT count(*)::int AS count FROM reliability_effects WHERE message_id = $1',
        [messageId],
      );
      expect(effectsForMessage.rows[0].count).toBe(1);
    } finally {
      await second.close();
    }
  });

  test('BullMQ failed jobs are observable after an unsupported consumer topic', async () => {
    const jobId = `unsupported-${randomUUID()}`;
    await queue.add('reliability.unsupported', { label: 'invalid' }, { jobId });
    await waitForJobState(jobId, ['failed']);

    const job = await queue.getJob(jobId);
    expect(await job.getState()).toBe('failed');
    expect(job.failedReason).toMatch(/Unsupported reliability job/);

    const snapshot = await status.snapshot();
    expect(snapshot.bullmq.failed).toBeGreaterThanOrEqual(1);
  });

  test('Valkey outage: relay sees lag, retries, recovers, and dead-letters an exhausted message', async () => {
    try {
      await proxy.stop();
      const transient = await producer.createEffect('outage-recover');

      const first = await relay.runOnce();
      expect(first.retried).toBe(1);
      await sleep(25);
      const during = await relay.stats();
      expect(during.pending).toBeGreaterThanOrEqual(1);
      expect(during.lagMs).toBeGreaterThan(0);

      await proxy.start();
      await queue.waitUntilReady();
      const recovered = await waitFor(async () => {
        const run = await relay.runOnce();
        return run.published > 0 ? run : false;
      }, { timeoutMs: 20_000, intervalMs: 100 });
      expect(recovered.published).toBe(1);
      await waitFor(async () => (await countEffects()) === 1);
      expect(await countOutbox()).toBe(0);

      await proxy.stop();
      const doomed = await producer.createEffect('outage-doomed');
      let deadLettered = 0;
      for (let attempt = 0; attempt < 4 && deadLettered === 0; attempt += 1) {
        const run = await relay.runOnce();
        deadLettered += run.deadLettered;
        if (deadLettered === 0) {
          await sleep(50);
        }
      }
      expect(deadLettered).toBe(1);

      const letters = await deadLetters.list({ topic: RELIABILITY_EFFECT_TOPIC });
      const letter = letters.find((entry) => entry.id === doomed.messageId);
      expect(letter).toMatchObject({ reason: 'exhausted', attempts: 2 });

      const stats = await relay.stats();
      expect(stats.deadLetters).toBe(1);
      expect(transient.messageId).not.toBe(doomed.messageId);
    } finally {
      await proxy.start();
      await queue.waitUntilReady().catch(() => {});
    }
  });

  test('retention sweeper prunes old inbox records and purges old dead letters', async () => {
    const old = Date.now() - 40 * 86_400_000;
    await dbService.pool.query(
      `INSERT INTO nest_outbox.inbox (consumer, message_id, processed_at)
       VALUES ($1, $2, $3)`,
      ['sweep-consumer', 'sweep-old-message', old],
    );
    await dbService.pool.query(
      `INSERT INTO nest_outbox.dead_letters
         (id, seq, topic, payload, headers, key, created_at, attempts, last_error,
          history, reason, failed_at)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, NULL, $6, $7, $8, $9::jsonb, $10, $11)`,
      [
        'sweep-old-dead-letter',
        900_000,
        'retention.test',
        JSON.stringify({}),
        '{}',
        old,
        1,
        'test failure',
        '[]',
        'exhausted',
        old,
      ],
    );

    const swept = await sweeper.sweep(new Date());
    expect(swept.inboxPruned).toBeGreaterThanOrEqual(1);
    expect(swept.deadLettersPurged).toBeGreaterThanOrEqual(1);

    const inbox = await dbService.pool.query(
      "SELECT count(*)::int AS count FROM nest_outbox.inbox WHERE consumer = 'sweep-consumer'",
    );
    const dead = await dbService.pool.query(
      "SELECT count(*)::int AS count FROM nest_outbox.dead_letters WHERE id = 'sweep-old-dead-letter'",
    );
    expect(inbox.rows[0].count).toBe(0);
    expect(dead.rows[0].count).toBe(0);
  });
});
