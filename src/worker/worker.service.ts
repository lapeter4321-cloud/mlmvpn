import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';

/**
 * Minimal worker process for M0-03; queue consumers arrive with BullMQ in M0-05.
 */
@Injectable()
export class WorkerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(WorkerService.name);
  private keepAlive: NodeJS.Timeout | undefined;

  onApplicationBootstrap(): void {
    // Without queue consumers (M0-05) the context has no I/O handles, so keep the process alive until a signal arrives.
    this.keepAlive = setInterval(() => undefined, 60_000);
    this.logger.log('Worker started; no queue consumers are registered yet (BullMQ is M0-05).');
  }

  onApplicationShutdown(signal?: string): void {
    if (this.keepAlive) {
      clearInterval(this.keepAlive);
      this.keepAlive = undefined;
    }
    this.logger.log(`Worker stopped${signal ? ` after ${signal}` : ''}.`);
  }
}
