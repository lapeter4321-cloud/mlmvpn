import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from '../users/schema.js';

const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/**
 * Current referral forest. A row without a parent is an explicit root; an
 * account without a row is also a root until it first participates. The
 * primary key enforces at most one current parent per account.
 */
export const referralEdges = pgTable(
  'referral_edges',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'restrict' }),
    parentId: uuid('parent_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('referral_edges_parent_id_idx').on(table.parentId),
    check(
      'referral_edges_not_self',
      sql`${table.accountId} <> ${table.parentId}`,
    ),
  ],
);

/**
 * One stable personal referral token per account. The token is the only thing
 * a public link reveals; the inviter is resolved server-side and must still be
 * active when the token is used.
 */
export const referralLinks = pgTable('referral_links', {
  accountId: uuid('account_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'restrict' }),
  token: text('token').notNull().unique(),
  createdAt: createdAt(),
});

/**
 * A referral token waiting for a new account to be established. Keys are
 * prefixed (`email:` | `oidc:`) so the two identity flows cannot collide.
 * Rows are single-use and expire with the sign-in transaction window.
 */
export const pendingReferrals = pgTable(
  'pending_referrals',
  {
    key: text('key').primaryKey(),
    referralToken: text('referral_token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index('pending_referrals_expires_at_idx').on(table.expiresAt),
  ],
);

/**
 * Current qualification result for an active account. Deleted accounts have
 * no row: Q(u) requires A(u), and deletion removes the node from the graph.
 */
export const accountQualification = pgTable(
  'account_qualification',
  {
    accountId: uuid('account_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'restrict' }),
    qualified: boolean('qualified').notNull(),
    reason: text('reason', {
      enum: ['paid_period', 'qualified_referrals', 'no_qualified_basis'],
    }).notNull(),
    paidActive: boolean('paid_active').notNull(),
    qualifiedDirectReferrals: integer('qualified_direct_referrals').notNull(),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('account_qualification_qualified_idx').on(table.qualified),
  ],
);

/**
 * Immutable qualification history: result, reason, input snapshot and time.
 * Deleted-account rows use the inactive reason; history is retained.
 */
export const qualificationHistory = pgTable(
  'qualification_history',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    accountId: uuid('account_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    qualified: boolean('qualified').notNull(),
    reason: text('reason', {
      enum: [
        'paid_period',
        'qualified_referrals',
        'no_qualified_basis',
        'inactive',
      ],
    }).notNull(),
    paidActive: boolean('paid_active').notNull(),
    qualifiedDirectReferrals: integer('qualified_direct_referrals').notNull(),
    evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index('qualification_history_account_id_idx').on(table.accountId),
    index('qualification_history_evaluated_at_idx').on(table.evaluatedAt),
  ],
);

/**
 * Append-only referral audit. Account IDs are internal identifiers; personal
 * data is not stored here, so history survives account deletion anonymized.
 */
export const referralHistory = pgTable(
  'referral_history',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    accountId: uuid('account_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    previousParentId: uuid('previous_parent_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    newParentId: uuid('new_parent_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    action: text('action', {
      enum: ['attach', 'reparent', 'detach', 'account_deleted'],
    }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index('referral_history_account_id_idx').on(table.accountId),
    index('referral_history_created_at_idx').on(table.createdAt),
  ],
);
