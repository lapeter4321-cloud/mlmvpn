import { sql } from 'drizzle-orm';
import {
  bigint,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/**
 * M0-04 auth spike users. Email is the verified login email; Telegram-only users
 * have NULL. Billing email and account deletion are not part of this spike.
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    verifiedLoginEmail: text('verified_login_email'),
    status: text('status', { enum: ['active', 'deleted'] })
      .notNull()
      .default('active'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('users_verified_login_email_uq').on(table.verifiedLoginEmail)],
);

/**
 * External identities are keyed by (provider, subject). Telegram's numeric user
 * id is stored separately from the OIDC subject.
 */
export const externalIdentities = pgTable(
  'external_identities',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    externalNumericId: bigint('external_numeric_id', { mode: 'number' }),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('external_identities_provider_subject_uq').on(table.provider, table.subject),
    uniqueIndex('external_identities_provider_numeric_uq').on(
      table.provider,
      table.externalNumericId,
    ),
  ],
);
