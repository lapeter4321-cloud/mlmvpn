import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { MailModule, ResendTransport } from '@nestjs/mail';
import { OutboxModule, OutboxStorage } from '@nestjs/outbox';
import { fromDrizzle, PostgresOutboxStore } from '@nestjs/outbox/postgres';
import { DatabaseModule } from '../db/database.module.js';
import { DatabaseService } from '../db/database.service.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { NOTIFICATION_EMAIL_TOPIC } from '../notifications/notification.constants.js';
import { BullMqOutboxTransport } from './bullmq-outbox.transport.js';
import {
  RELIABILITY_QUEUE_NAME,
} from './reliability.constants.js';
import {
  readReliabilityConfig,
  readValkeyConnection,
} from './reliability.config.js';
import { ReliabilityEffectService } from './reliability-effect.service.js';
import { ReliabilityEffectWorker } from './reliability-effect.worker.js';
import { ReliabilityProducer } from './reliability.producer.js';
import { ReliabilityStatusService } from './reliability-status.service.js';
import { ReliabilitySweeper } from './reliability-sweeper.service.js';

const reliabilityQueue = BullModule.registerQueue({
  name: RELIABILITY_QUEUE_NAME,
});

/**
 * Standalone M0-05 spike root. Production wiring (main AppModule, env schema,
 * deployment migrations, authenticated metrics) belongs to M1/M6.
 */
@Module({
  imports: [
    DatabaseModule,
    BullModule.forRootAsync({
      useFactory: () => ({
        connection: readValkeyConnection(),
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'fixed', delay: 100 },
        },
      }),
    }),
    reliabilityQueue,
    OutboxModule.forRootAsync({
      transports: { bullmq: BullMqOutboxTransport },
      useFactory: () => {
        const config = readReliabilityConfig();
        return {
          route: (message: { topic: string }) =>
            message.topic === NOTIFICATION_EMAIL_TOPIC ? 'local' : 'bullmq',
          relay: {
            enabled: config.relayEnabled,
            publishTimeout: 5_000,
          },
          retry: {
            attempts: config.outboxRetryAttempts,
            backoff: {
              delay: config.outboxRetryBackoffMs,
              factor: 1,
              maxDelay: config.outboxRetryBackoffMs,
              jitter: 'none' as const,
            },
          },
        };
      },
    }),
    MailModule.forRootAsync({
      useFactory: () => {
        const config = readReliabilityConfig();
        return {
          transport: new ResendTransport({
            apiKey: config.resendApiKey,
            ...(config.resendBaseUrl
              ? { baseUrl: config.resendBaseUrl }
              : {}),
          }),
          from: config.mailFrom,
        };
      },
    }),
    NotificationsModule,
  ],
  providers: [
    {
      provide: PostgresOutboxStore,
      inject: [DatabaseService, OutboxStorage],
      useFactory: (database: DatabaseService, storage: OutboxStorage) =>
        new PostgresOutboxStore(
          { executor: fromDrizzle(database.db) },
          storage,
        ),
    },
    ReliabilityProducer,
    ReliabilityEffectService,
    ReliabilityEffectWorker,
    ReliabilitySweeper,
    ReliabilityStatusService,
  ],
})
export class ReliabilitySpikeModule {}
