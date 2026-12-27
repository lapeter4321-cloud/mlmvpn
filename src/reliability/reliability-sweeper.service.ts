import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { OutboxDeadLetters, OutboxInbox } from '@nestjs/outbox';
import { readReliabilityConfig } from './reliability.config.js';

export interface SweepResult {
  inboxPruned: number;
  deadLettersPurged: number;
}

/**
 * Retention sweeper. Nothing in @nestjs/outbox removes inbox rows or handled dead
 * letters for us; this thin service does it on a timer and can be driven explicitly by
 * tests. The timer is unref'd so it never keeps a test/CLI process alive.
 */
@Injectable()
export class ReliabilitySweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReliabilitySweeper.name);
  private readonly config = readReliabilityConfig();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly inbox: OutboxInbox,
    private readonly deadLetters: OutboxDeadLetters,
  ) {}

  onModuleInit(): void {
    if (this.config.sweepIntervalMs === 0) {
      return;
    }
    this.timer = setInterval(() => {
      void this.sweep().catch((error: unknown) => {
        this.logger.error(
          `Retention sweep failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }, this.config.sweepIntervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async sweep(now: Date = new Date()): Promise<SweepResult> {
    const inboxPruned = await this.inbox.prune(
      `${this.config.inboxRetentionDays}d`,
    );
    const deadLettersPurged = await this.deadLetters.purge({
      failedBefore: new Date(
        now.getTime() - this.config.deadLetterRetentionDays * 86_400_000,
      ),
    });
    return { inboxPruned, deadLettersPurged };
  }
}
