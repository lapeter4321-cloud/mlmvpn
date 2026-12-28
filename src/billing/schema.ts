import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from '../users/schema.js';

const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

/**
 * Payment intents are internal payment attempts. The provider may not have
 * assigned an external id yet; a repeated internal idempotency key or repeated
 * provider id always resolves to the same intent.
 */
export const billingPaymentIntents = pgTable(
  'billing_payment_intents',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    accountId: uuid('account_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    providerPaymentIntentId: text('provider_payment_intent_id'),
    offerId: text('offer_id'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    type: text('type', {
      enum: ['one_time', 'subscription'],
    }).notNull(),
    status: text('status', {
      enum: ['new', 'pending', 'completed', 'failed', 'cancelled', 'unknown'],
    })
      .notNull()
      .default('new'),
    paymentUrl: text('payment_url'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('billing_payment_intents_provider_external_uq').on(
      table.provider,
      table.providerPaymentIntentId,
    ),
    index('billing_payment_intents_account_idx').on(table.accountId),
    check(
      'billing_payment_intents_amount_nonnegative',
      sql`${table.amountMinor} >= 0`,
    ),
    check(
      'billing_payment_intents_currency_len',
      sql`char_length(${table.currency}) = 3`,
    ),
  ],
);

/**
 * Durable creation command for a Lava invoice. It is committed in the same
 * transaction as the internal payment intent, before POST /api/v3/invoice.
 * Pending commands are marked unknown after a crash and then reconciled by
 * provider read/search; they are never blindly re-sent.
 */
export const billingPaymentCommands = pgTable(
  'billing_payment_commands',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    paymentIntentId: uuid('payment_intent_id')
      .notNull()
      .unique()
      .references(() => billingPaymentIntents.id, { onDelete: 'restrict' }),
    accountId: uuid('account_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    variant: text('variant', {
      enum: ['one_time', 'recurring'],
    }).notNull(),
    offerId: text('offer_id').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    status: text('status', {
      enum: ['pending', 'succeeded', 'failed', 'unknown'],
    })
      .notNull()
      .default('pending'),
    providerPaymentIntentId: text('provider_payment_intent_id'),
    errorKind: text('error_kind'),
    errorMessage: text('error_message'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index('billing_payment_commands_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
    index('billing_payment_commands_account_idx').on(table.accountId),
    check(
      'billing_payment_commands_amount_nonnegative',
      sql`${table.amountMinor} >= 0`,
    ),
    check(
      'billing_payment_commands_currency_len',
      sql`char_length(${table.currency}) = 3`,
    ),
    check(
      'billing_payment_commands_status_check',
      sql`${table.status} in ('pending', 'succeeded', 'failed', 'unknown')`,
    ),
  ],
);

export const billingSubscriptions = pgTable(
  'billing_subscriptions',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    accountId: uuid('account_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    providerSubscriptionId: text('provider_subscription_id').notNull(),
    offerId: text('offer_id'),
    firstPaymentIntentId: uuid('first_payment_intent_id').references(
      () => billingPaymentIntents.id,
      { onDelete: 'restrict' },
    ),
    status: text('status', {
      enum: ['active', 'cancelled', 'failed', 'expired', 'unknown'],
    })
      .notNull()
      .default('active'),
    accessEndsAt: timestamp('access_ends_at', { withTimezone: true }),
    nextChargeAt: timestamp('next_charge_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('billing_subscriptions_provider_external_uq').on(
      table.provider,
      table.providerSubscriptionId,
    ),
    index('billing_subscriptions_account_idx').on(table.accountId),
  ],
);

export const billingRenewals = pgTable(
  'billing_renewals',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    accountId: uuid('account_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    provider: text('provider').notNull(),
    providerRenewalId: text('provider_renewal_id').notNull(),
    subscriptionId: uuid('subscription_id').references(
      () => billingSubscriptions.id,
      { onDelete: 'restrict' },
    ),
    status: text('status', {
      enum: ['succeeded', 'failed', 'unknown'],
    })
      .notNull()
      .default('unknown'),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    attempts: integer('attempts').notNull().default(0),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('billing_renewals_provider_external_uq').on(
      table.provider,
      table.providerRenewalId,
    ),
    index('billing_renewals_subscription_idx').on(table.subscriptionId),
    check('billing_renewals_amount_nonnegative', sql`${table.amountMinor} >= 0`),
    check('billing_renewals_currency_len', sql`char_length(${table.currency}) = 3`),
    check('billing_renewals_attempts_nonnegative', sql`${table.attempts} >= 0`),
  ],
);

/**
 * A confirmed successful payment. There is at most one payment per payment
 * intent and at most one per renewal; the source XOR prevents ambiguous rows.
 * The original successful row is never overwritten by refunds/chargebacks.
 */
export const billingPayments = pgTable(
  'billing_payments',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    accountId: uuid('account_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    provider: text('provider').notNull(),
    paymentIntentId: uuid('payment_intent_id').references(
      () => billingPaymentIntents.id,
      { onDelete: 'restrict' },
    ),
    renewalId: uuid('renewal_id').references(() => billingRenewals.id, {
      onDelete: 'restrict',
    }),
    subscriptionId: uuid('subscription_id').references(
      () => billingSubscriptions.id,
      { onDelete: 'restrict' },
    ),
    amountMinor: bigint('amount_minor', { mode: 'number' }).notNull(),
    currency: text('currency').notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('billing_payments_payment_intent_uq').on(table.paymentIntentId),
    uniqueIndex('billing_payments_renewal_uq').on(table.renewalId),
    index('billing_payments_account_idx').on(table.accountId),
    check('billing_payments_amount_nonnegative', sql`${table.amountMinor} >= 0`),
    check('billing_payments_currency_len', sql`char_length(${table.currency}) = 3`),
    check(
      'billing_payments_source_xor',
      sql`(${table.paymentIntentId} IS NOT NULL) <> (${table.renewalId} IS NOT NULL)`,
    ),
  ],
);

export const billingPaidPeriods = pgTable(
  'billing_paid_periods',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    accountId: uuid('account_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    subscriptionId: uuid('subscription_id').references(
      () => billingSubscriptions.id,
      { onDelete: 'restrict' },
    ),
    paymentId: uuid('payment_id').references(() => billingPayments.id, {
      onDelete: 'restrict',
    }),
    renewalId: uuid('renewal_id').references(() => billingRenewals.id, {
      onDelete: 'restrict',
    }),
    startAt: timestamp('start_at', { withTimezone: true }).notNull(),
    endAt: timestamp('end_at', { withTimezone: true }).notNull(),
    status: text('status', { enum: ['active', 'cancelled'] })
      .notNull()
      .default('active'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex('billing_paid_periods_payment_uq').on(table.paymentId),
    uniqueIndex('billing_paid_periods_renewal_uq').on(table.renewalId),
    index('billing_paid_periods_account_idx').on(table.accountId),
    check('billing_paid_periods_time_order', sql`${table.endAt} > ${table.startAt}`),
    check(
      'billing_paid_periods_source_xor',
      sql`(${table.paymentId} IS NOT NULL) <> (${table.renewalId} IS NOT NULL)`,
    ),
  ],
);

/**
 * Append-only financial audit. The original successful payment remains;
 * refund/chargeback and lifecycle adjustments are separate rows keyed by a
 * dedupe key from the provider event or reconciliation.
 */
export const billingFinancialEvents = pgTable(
  'billing_financial_events',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    accountId: uuid('account_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    provider: text('provider').notNull(),
    providerEventId: text('provider_event_id'),
    dedupeKey: text('dedupe_key').notNull().unique(),
    type: text('type', {
      enum: [
        'payment_succeeded',
        'payment_failed',
        'renewal_succeeded',
        'renewal_failed',
        'refund_succeeded',
        'chargeback_initiated',
        'chargeback_confirmed',
        'subscription_cancelled',
        'subscription_expired',
      ],
    }).notNull(),
    paymentId: uuid('payment_id').references(() => billingPayments.id, {
      onDelete: 'restrict',
    }),
    paymentIntentId: uuid('payment_intent_id').references(
      () => billingPaymentIntents.id,
      { onDelete: 'restrict' },
    ),
    subscriptionId: uuid('subscription_id').references(
      () => billingSubscriptions.id,
      { onDelete: 'restrict' },
    ),
    renewalId: uuid('renewal_id').references(() => billingRenewals.id, {
      onDelete: 'restrict',
    }),
    amountMinor: bigint('amount_minor', { mode: 'number' }),
    currency: text('currency'),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    index('billing_financial_events_account_idx').on(table.accountId),
    index('billing_financial_events_payment_idx').on(table.paymentId),
    check(
      'billing_financial_events_amount_nonnegative',
      sql`${table.amountMinor} IS NULL OR ${table.amountMinor} >= 0`,
    ),
    check(
      'billing_financial_events_currency_len',
      sql`${table.currency} IS NULL OR char_length(${table.currency}) = 3`,
    ),
    check(
      'billing_financial_events_amount_currency_pair',
      sql`(${table.amountMinor} IS NULL) = (${table.currency} IS NULL)`,
    ),
  ],
);

/**
 * Raw Lava webhook inbox. The row is written before any business effect; a
 * duplicate (provider,event_id) is acknowledged without creating another row.
 * Broken/unknown signed events remain here in quarantine with their raw body.
 */
export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    provider: text('provider').notNull(),
    eventId: text('event_id'),
    eventType: text('event_type'),
    eventVersion: integer('event_version'),
    providerCreatedAt: timestamp('provider_created_at', {
      withTimezone: true,
    }),
    deliveryAttempt: integer('delivery_attempt'),
    dedupeKey: text('dedupe_key').notNull().unique(),
    rawBody: text('raw_body'),
    rawBodyBase64: text('raw_body_base64').notNull(),
    rawBodySha256: text('raw_body_sha256').notNull(),
    headers: jsonb('headers')
      .$type<Record<string, string | null>>()
      .notNull(),
    signatureVerified: boolean('signature_verified').notNull().default(false),
    status: text('status', { enum: ['inbox', 'quarantine'] }).notNull(),
    quarantineReason: text('quarantine_reason'),
    payload: jsonb('payload'),
    normalizedEvent: jsonb('normalized_event'),
    receivedAt: timestamp('received_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
    processingAttempts: integer('processing_attempts').notNull().default(0),
    lastProcessingError: text('last_processing_error'),
    nextProcessingAt: timestamp('next_processing_at', {
      withTimezone: true,
    }),
  },
  (table) => [
    uniqueIndex('webhook_events_provider_event_uq').on(
      table.provider,
      table.eventId,
    ),
    index('webhook_events_status_received_idx').on(
      table.status,
      table.receivedAt,
    ),
    index('webhook_events_processing_idx').on(
      table.status,
      table.processedAt,
      table.nextProcessingAt,
    ),
    check(
      'webhook_events_status_check',
      sql`${table.status} in ('inbox', 'quarantine')`,
    ),
    check(
      'webhook_events_delivery_attempt_nonnegative',
      sql`${table.deliveryAttempt} IS NULL OR ${table.deliveryAttempt} >= 0`,
    ),
  ],
);

/**
 * Durable integration incident for outcomes that need reconciliation or an
 * operator decision. M3-05 records unknown subscription cancellations; M3-06
 * builds the reconciliation/operator workflow on top of the same records.
 */
export const integrationIncidents = pgTable(
  'integration_incidents',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    provider: text('provider').notNull(),
    type: text('type').notNull(),
    dedupeKey: text('dedupe_key').notNull().unique(),
    accountId: uuid('account_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    subscriptionId: uuid('subscription_id').references(
      () => billingSubscriptions.id,
      { onDelete: 'restrict' },
    ),
    providerSubscriptionId: text('provider_subscription_id'),
    status: text('status', { enum: ['open', 'resolved'] })
      .notNull()
      .default('open'),
    reason: text('reason').notNull(),
    details: jsonb('details'),
    resolutionNote: text('resolution_note'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  },
  (table) => [
    index('integration_incidents_status_created_idx').on(
      table.status,
      table.createdAt,
    ),
    index('integration_incidents_account_idx').on(table.accountId),
    check(
      'integration_incidents_status_check',
      sql`${table.status} in ('open', 'resolved')`,
    ),
  ],
);

/**
 * Durable backoff/attempt state for reconciliation tasks. A task is keyed by
 * a domain entity or incident id; blocked tasks are never retried blindly and
 * remain visible through their integration incident.
 */
export const reconciliationTasks = pgTable(
  'reconciliation_tasks',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    taskType: text('task_type').notNull(),
    entityId: uuid('entity_id').notNull(),
    attempts: integer('attempts').notNull().default(0),
    blocked: boolean('blocked').notNull().default(false),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    lastError: text('last_error'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex('reconciliation_tasks_entity_uq').on(
      table.taskType,
      table.entityId,
    ),
    index('reconciliation_tasks_due_idx').on(
      table.taskType,
      table.blocked,
      table.nextAttemptAt,
    ),
    check(
      'reconciliation_tasks_attempts_nonnegative',
      sql`${table.attempts} >= 0`,
    ),
  ],
);

export const integrationIncidentHistory = pgTable(
  'integration_incident_history',
  {
    id: uuid('id')
      .primaryKey()
      .default(sql`uuidv7()`),
    incidentId: uuid('incident_id')
      .notNull()
      .references(() => integrationIncidents.id, { onDelete: 'restrict' }),
    action: text('action', {
      enum: ['opened', 'reopened', 'resolved', 'note', 'recurrence'],
    }).notNull(),
    note: text('note'),
    details: jsonb('details'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index('integration_incident_history_incident_idx').on(
      table.incidentId,
      table.createdAt,
    ),
  ],
);
