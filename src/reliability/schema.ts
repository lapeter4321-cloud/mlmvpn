import { sql } from 'drizzle-orm';
import {
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * Producer-side probe row. It commits in the same transaction as the outbox message,
 * so tests can prove the event was not published for a rolled-back business write.
 */
export const reliabilityRequests = pgTable('reliability_requests', {
  id: uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`),
  label: text('label').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
});

/**
 * Consumer-side probe row. The unique message id makes the business effect exactly-once
 * even when the BullMQ job is replayed after its queue entry was removed.
 */
export const reliabilityEffects = pgTable(
  'reliability_effects',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    messageId: text('message_id').notNull(),
    topic: text('topic').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    processedAt: at('processed_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('reliability_effects_message_id_uq').on(table.messageId)],
);
