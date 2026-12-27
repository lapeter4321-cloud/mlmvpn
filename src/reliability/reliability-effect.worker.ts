import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { OutboxMessage } from '@nestjs/outbox';
import { UnrecoverableError, type Job } from 'bullmq';
import {
  RELIABILITY_EFFECT_TOPIC,
  RELIABILITY_QUEUE_NAME,
} from './reliability.constants.js';
import { ReliabilityEffectService } from './reliability-effect.service.js';

@Processor(RELIABILITY_QUEUE_NAME, { concurrency: 4 })
export class ReliabilityEffectWorker extends WorkerHost {
  private readonly logger = new Logger(ReliabilityEffectWorker.name);

  constructor(private readonly effects: ReliabilityEffectService) {
    super();
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.warn(`BullMQ worker error: ${error.message}`);
  }

  override async process(job: Job<OutboxMessage>): Promise<unknown> {
    if (job.name !== RELIABILITY_EFFECT_TOPIC) {
      throw new UnrecoverableError(
        `Unsupported reliability job "${job.name}"`,
      );
    }
    return this.effects.apply(job.data);
  }
}
