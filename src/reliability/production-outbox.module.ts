import process from 'node:process';
import { Module } from '@nestjs/common';
import { OutboxModule, OutboxStorage } from '@nestjs/outbox';
import { fromDrizzle, PostgresOutboxStore } from '@nestjs/outbox/postgres';
import { DatabaseModule } from '../db/database.module.js';
import { DatabaseService } from '../db/database.service.js';

/**
 * Production outbox store for domain events. The relay stays off until M3 has
 * a consumer for account.deleted/Lava cancellation; the message is still
 * durable in nest_outbox.messages and survives API restarts.
 *
 * Health/echo unit tests set OUTBOX_STORE=memory so they keep running without
 * PostgreSQL; the real deployment always uses the Postgres store.
 */
@Module({
  imports: [
    DatabaseModule,
    OutboxModule.forRootAsync({
      useFactory: () => ({
        relay: { enabled: false },
        allowInMemoryStorage: process.env.OUTBOX_STORE === 'memory',
      }),
    }),
  ],
  providers: [
    {
      provide: PostgresOutboxStore,
      inject: [DatabaseService, OutboxStorage],
      useFactory: (database: DatabaseService, storage: OutboxStorage) => {
        if (process.env.OUTBOX_STORE === 'memory') {
          return null;
        }
        return new PostgresOutboxStore(
          { executor: fromDrizzle(database.db) },
          storage,
        );
      },
    },
  ],
})
export class ProductionOutboxModule {}
