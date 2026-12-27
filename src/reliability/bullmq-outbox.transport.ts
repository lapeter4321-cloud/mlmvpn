import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { OutboxMessage } from '@nestjs/outbox';
import { OutboxTransport } from '@nestjs/outbox';
import { Queue } from 'bullmq';
import process from 'node:process';
import { RELIABILITY_QUEUE_NAME } from './reliability.constants.js';
import { readValkeyConnection } from './reliability.config.js';

/**
 * Publishes an outbox message as a BullMQ job. BullMQ ignores a duplicate while a
 * job with the same id still exists, so the outbox can retry a publish after a crash.
 * Once the job is removed, the consumer's database inbox is the remaining guard.
 *
 * This is a producer-only queue with `maxRetriesPerRequest: 1`, so a Valkey outage
 * fails a publish attempt quickly and the relay can retry with its own backoff.
 */
@Injectable()
export class BullMqOutboxTransport
  extends OutboxTransport
  implements OnModuleDestroy
{
  private readonly logger = new Logger(BullMqOutboxTransport.name);
  private readonly queue: Queue;

  constructor() {
    super();
    this.queue = new Queue(RELIABILITY_QUEUE_NAME, {
      connection: readValkeyConnection(process.env, {
        maxRetriesPerRequest: 1,
      }),
    });
    this.queue.on('error', (error: Error) => {
      this.logger.warn(`BullMQ producer error: ${error.message}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close();
  }

  override async publish(
    message: OutboxMessage,
    { signal }: { signal: AbortSignal },
  ): Promise<void> {
    if (signal.aborted) {
      throw signal.reason ?? new Error('Outbox publish was aborted');
    }

    const add = this.queue.add(message.topic, message, {
      jobId: message.id,
      attempts: 3,
      backoff: { type: 'fixed', delay: 100 },
    });
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () =>
        reject(signal.reason ?? new Error('Outbox publish was aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
      await Promise.race([add, aborted]);
    } finally {
      if (onAbort) {
        signal.removeEventListener('abort', onAbort);
      }
    }
  }
}
