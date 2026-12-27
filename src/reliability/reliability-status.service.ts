import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { OutboxDeadLetters, OutboxRelay } from '@nestjs/outbox';
import type { Queue } from 'bullmq';
import { RELIABILITY_QUEUE_NAME } from './reliability.constants.js';

/**
 * Read-only observability seam for the spike: outbox lag/DLQ and the BullMQ job
 * counts, including failed jobs, in one object. Production should expose an
 * authenticated metrics/health endpoint instead of this method directly.
 */
@Injectable()
export class ReliabilityStatusService {
  private readonly logger = new Logger(ReliabilityStatusService.name);

  constructor(
    private readonly relay: OutboxRelay,
    private readonly deadLetters: OutboxDeadLetters,
    @InjectQueue(RELIABILITY_QUEUE_NAME) private readonly queue: Queue,
  ) {
    this.queue.on('error', (error: Error) => {
      this.logger.warn(`BullMQ queue error: ${error.message}`);
    });
  }

  async snapshot() {
    const [outbox, bullmq, deadLetters] = await Promise.all([
      this.relay.stats(),
      this.queue.getJobCounts(),
      this.deadLetters.list({ limit: 20 }),
    ]);
    return {
      outbox,
      bullmq,
      deadLetters: deadLetters.map((letter) => ({
        id: letter.id,
        topic: letter.topic,
        reason: letter.reason,
        attempts: letter.attempts,
        failedAt: letter.failedAt,
      })),
    };
  }
}
