import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/database.service.js';
import { DatabaseService } from '../db/database.service.js';
import { users } from '../users/schema.js';
import {
  billingFinancialEvents,
  billingPaidPeriods,
  billingPayments,
  billingPaymentIntents,
  billingRenewals,
  billingSubscriptions,
} from './schema.js';

export type BillingTransaction = Parameters<
  Parameters<Database['transaction']>[0]
>[0];

type PaymentIntentType = 'one_time' | 'subscription';
type PaymentIntentStatus =
  | 'new'
  | 'pending'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'unknown';
type SubscriptionStatus =
  | 'active'
  | 'cancelled'
  | 'failed'
  | 'expired'
  | 'unknown';
type RenewalStatus = 'succeeded' | 'failed' | 'unknown';
type FinancialEventType =
  | 'payment_succeeded'
  | 'payment_failed'
  | 'renewal_succeeded'
  | 'renewal_failed'
  | 'refund_succeeded'
  | 'chargeback_initiated'
  | 'chargeback_confirmed'
  | 'subscription_cancelled'
  | 'subscription_expired';

export interface CreatePaymentIntentInput {
  accountId: string;
  provider: string;
  idempotencyKey: string;
  amountMinor: number;
  currency: string;
  type: PaymentIntentType;
  offerId?: string | null;
  providerPaymentIntentId?: string | null;
  status?: PaymentIntentStatus;
  paymentUrl?: string | null;
}

export interface UpdatePaymentIntentInput {
  providerPaymentIntentId?: string | null;
  status?: PaymentIntentStatus;
  paymentUrl?: string | null;
}

export interface UpsertSubscriptionInput {
  accountId: string;
  provider: string;
  providerSubscriptionId: string;
  offerId?: string | null;
  firstPaymentIntentId?: string | null;
  status?: SubscriptionStatus;
  accessEndsAt?: Date | null;
  nextChargeAt?: Date | null;
  cancelledAt?: Date | null;
}

export interface UpsertRenewalInput {
  accountId?: string | null;
  provider: string;
  providerRenewalId: string;
  subscriptionId?: string | null;
  status: RenewalStatus;
  amountMinor: number;
  currency: string;
  attempts: number;
  occurredAt: Date;
}

export interface RecordPaymentInput {
  accountId: string;
  provider: string;
  paymentIntentId?: string | null;
  renewalId?: string | null;
  subscriptionId?: string | null;
  amountMinor: number;
  currency: string;
  paidAt: Date;
}

export interface RecordPaidPeriodInput {
  accountId: string;
  subscriptionId?: string | null;
  paymentId?: string | null;
  renewalId?: string | null;
  startAt: Date;
  endAt: Date;
}

export interface AppendFinancialEventInput {
  accountId?: string | null;
  provider: string;
  providerEventId?: string | null;
  dedupeKey: string;
  type: FinancialEventType;
  paymentId?: string | null;
  paymentIntentId?: string | null;
  subscriptionId?: string | null;
  renewalId?: string | null;
  amountMinor?: number | null;
  currency?: string | null;
  occurredAt: Date;
}

function intentTransitionAllowed(
  from: PaymentIntentStatus,
  to: PaymentIntentStatus,
): boolean {
  if (from === to) {
    return true;
  }
  if (from === 'completed' || from === 'failed' || from === 'cancelled') {
    return false;
  }
  if (from === 'pending' && to === 'new') {
    return false;
  }
  if (from === 'unknown' && to === 'new') {
    return false;
  }
  return true;
}

function subscriptionTransitionAllowed(
  from: SubscriptionStatus,
  to: SubscriptionStatus,
): boolean {
  if (from === to) {
    return true;
  }
  if (from === 'unknown') {
    return true;
  }
  if (from === 'active') {
    return to === 'cancelled' || to === 'failed' || to === 'expired';
  }
  if (from === 'failed') {
    return to === 'cancelled' || to === 'expired';
  }
  if (from === 'cancelled') {
    return to === 'expired';
  }
  return false;
}

function renewalTransitionAllowed(
  from: RenewalStatus,
  to: RenewalStatus,
): boolean {
  if (from === to) {
    return true;
  }
  if (from === 'unknown') {
    return to === 'failed' || to === 'succeeded';
  }
  if (from === 'failed') {
    return to === 'succeeded';
  }
  return false;
}

function sameDate(a: Date, b: Date): boolean {
  return a.getTime() === b.getTime();
}

@Injectable()
export class BillingRepository {
  constructor(private readonly database: DatabaseService) {}

  async createPaymentIntent(input: CreatePaymentIntentInput): Promise<{
    paymentIntent: typeof billingPaymentIntents.$inferSelect;
    created: boolean;
  }> {
    return this.database.db.transaction((tx) =>
      this.createPaymentIntentInTransaction(tx, input),
    );
  }

  async createPaymentIntentInTransaction(
    tx: BillingTransaction,
    input: CreatePaymentIntentInput,
  ): Promise<{
    paymentIntent: typeof billingPaymentIntents.$inferSelect;
    created: boolean;
  }> {
    const [created] = await tx
      .insert(billingPaymentIntents)
      .values({
        accountId: input.accountId,
        provider: input.provider,
        providerPaymentIntentId: input.providerPaymentIntentId ?? null,
        offerId: input.offerId ?? null,
        amountMinor: input.amountMinor,
        currency: input.currency,
        type: input.type,
        status: input.status ?? 'new',
        paymentUrl: input.paymentUrl ?? null,
        idempotencyKey: input.idempotencyKey,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return { paymentIntent: created, created: true };
    }

    const [byKey] = await tx
      .select()
      .from(billingPaymentIntents)
      .where(eq(billingPaymentIntents.idempotencyKey, input.idempotencyKey));
    if (byKey) {
      await this.assertPaymentIntentMatches(byKey, input);
      return { paymentIntent: byKey, created: false };
    }
    if (input.providerPaymentIntentId) {
      const [byProvider] = await tx
        .select()
        .from(billingPaymentIntents)
        .where(
          and(
            eq(billingPaymentIntents.provider, input.provider),
            eq(
              billingPaymentIntents.providerPaymentIntentId,
              input.providerPaymentIntentId,
            ),
          ),
        );
      if (byProvider) {
        await this.assertPaymentIntentMatches(byProvider, input);
        return { paymentIntent: byProvider, created: false };
      }
    }
    throw new Error('Could not create or find the payment intent');
  }

  /**
   * Provider ids, URLs and terminal statuses are write-once. A retry can fill
   * a missing field or advance a non-terminal status; it cannot clear or
   * regress an established value.
   */
  async updatePaymentIntent(
    id: string,
    patch: UpdatePaymentIntentInput,
  ): Promise<typeof billingPaymentIntents.$inferSelect> {
    return this.database.db.transaction((tx) =>
      this.updatePaymentIntentInTransaction(tx, id, patch),
    );
  }

  async updatePaymentIntentInTransaction(
    tx: BillingTransaction,
    id: string,
    patch: UpdatePaymentIntentInput,
  ): Promise<typeof billingPaymentIntents.$inferSelect> {
      const [existing] = await tx
        .select()
        .from(billingPaymentIntents)
        .where(eq(billingPaymentIntents.id, id))
        .for('update');
      if (!existing) {
        throw new NotFoundException('Payment intent not found');
      }

      const values: Partial<typeof billingPaymentIntents.$inferInsert> = {};
      if (patch.providerPaymentIntentId !== undefined) {
        const value = patch.providerPaymentIntentId;
        if (value === null) {
          if (existing.providerPaymentIntentId !== null) {
            throw new ConflictException('Provider payment intent id cannot be cleared');
          }
        } else if (existing.providerPaymentIntentId === null) {
          const byProvider = await tx
            .select()
            .from(billingPaymentIntents)
            .where(
              and(
                eq(billingPaymentIntents.provider, existing.provider),
                eq(billingPaymentIntents.providerPaymentIntentId, value),
              ),
            )
            .for('update');
          if (byProvider.some((row) => row.id !== existing.id)) {
            throw new ConflictException(
              'Provider payment intent id belongs to another intent',
            );
          }
          values.providerPaymentIntentId = value;
        } else if (existing.providerPaymentIntentId !== value) {
          throw new ConflictException(
            'Provider payment intent id cannot be changed',
          );
        }
      }

      if (patch.status !== undefined && patch.status !== existing.status) {
        if (!intentTransitionAllowed(existing.status, patch.status)) {
          throw new ConflictException(
            `Payment intent status cannot move from ${existing.status} to ${patch.status}`,
          );
        }
        values.status = patch.status;
      }

      if (patch.paymentUrl !== undefined) {
        const value = patch.paymentUrl;
        if (value === null) {
          if (existing.paymentUrl !== null) {
            throw new ConflictException('Payment URL cannot be cleared');
          }
        } else if (existing.paymentUrl === null) {
          values.paymentUrl = value;
        } else if (existing.paymentUrl !== value) {
          throw new ConflictException('Payment URL cannot be changed');
        }
      }

      if (Object.keys(values).length === 0) {
        return existing;
      }
      const [updated] = await tx
        .update(billingPaymentIntents)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(billingPaymentIntents.id, existing.id))
        .returning();
      if (!updated) {
        throw new NotFoundException('Payment intent not found');
      }
      return updated;
  }

  /**
   * Subscription provider identity is immutable; offer and first payment
   * intent are write-once. Status follows a forward-only state machine.
   * The row is locked so concurrent callers cannot lose each other's writes.
   */
  async upsertSubscription(
    input: UpsertSubscriptionInput,
  ): Promise<typeof billingSubscriptions.$inferSelect> {
    return this.database.db.transaction((tx) =>
      this.upsertSubscriptionInTransaction(tx, input),
    );
  }

  async upsertSubscriptionInTransaction(
    tx: BillingTransaction,
    input: UpsertSubscriptionInput,
  ): Promise<typeof billingSubscriptions.$inferSelect> {
      const [created] = await tx
        .insert(billingSubscriptions)
        .values({
          accountId: input.accountId,
          provider: input.provider,
          providerSubscriptionId: input.providerSubscriptionId,
          offerId: input.offerId ?? null,
          firstPaymentIntentId: input.firstPaymentIntentId ?? null,
          status: input.status ?? 'active',
          accessEndsAt: input.accessEndsAt ?? null,
          nextChargeAt: input.nextChargeAt ?? null,
          cancelledAt: input.cancelledAt ?? null,
        })
        .onConflictDoNothing()
        .returning();
      if (created) {
        return created;
      }

      const [existing] = await tx
        .select()
        .from(billingSubscriptions)
        .where(
          and(
            eq(billingSubscriptions.provider, input.provider),
            eq(
              billingSubscriptions.providerSubscriptionId,
              input.providerSubscriptionId,
            ),
          ),
        )
        .for('update');
      if (!existing) {
        throw new Error('Could not create or find the subscription');
      }
      if (
        existing.accountId !== input.accountId ||
        existing.provider !== input.provider
      ) {
        throw new ConflictException(
          'Subscription identity does not match the existing row',
        );
      }

      const values: Partial<typeof billingSubscriptions.$inferInsert> = {};
      if (input.offerId !== undefined && input.offerId !== null) {
        if (existing.offerId === null) {
          values.offerId = input.offerId;
        } else if (existing.offerId !== input.offerId) {
          throw new ConflictException('Subscription offer cannot be changed');
        }
      }
      if (input.firstPaymentIntentId !== undefined && input.firstPaymentIntentId !== null) {
        if (existing.firstPaymentIntentId === null) {
          values.firstPaymentIntentId = input.firstPaymentIntentId;
        } else if (existing.firstPaymentIntentId !== input.firstPaymentIntentId) {
          throw new ConflictException(
            'Subscription first payment intent cannot be changed',
          );
        }
      }
      if (input.status !== undefined && input.status !== existing.status) {
        if (!subscriptionTransitionAllowed(existing.status, input.status)) {
          throw new ConflictException(
            `Subscription status cannot move from ${existing.status} to ${input.status}`,
          );
        }
        values.status = input.status;
      }
      if (input.accessEndsAt !== undefined && input.accessEndsAt !== null) {
        const nextStatus = values.status ?? existing.status;
        const statusChanged = values.status !== undefined;
        const mayShorten =
          statusChanged ||
          nextStatus !== 'active' ||
          existing.status !== 'active';
        const shouldUpdate =
          existing.accessEndsAt === null ||
          input.accessEndsAt.getTime() > existing.accessEndsAt.getTime() ||
          (mayShorten && !sameDate(existing.accessEndsAt, input.accessEndsAt));
        if (shouldUpdate) {
          values.accessEndsAt = input.accessEndsAt;
        }
      }
      if (input.nextChargeAt !== undefined) {
        if (input.nextChargeAt === null) {
          if (existing.nextChargeAt !== null) {
            values.nextChargeAt = null;
          }
        } else if (
          existing.nextChargeAt === null ||
          !sameDate(existing.nextChargeAt, input.nextChargeAt)
        ) {
          values.nextChargeAt = input.nextChargeAt;
        }
      }
      if (input.cancelledAt !== undefined && input.cancelledAt !== null) {
        if (existing.cancelledAt === null) {
          values.cancelledAt = input.cancelledAt;
        } else if (!sameDate(existing.cancelledAt, input.cancelledAt)) {
          throw new ConflictException('Subscription cancellation time cannot be changed');
        }
      }

      if (Object.keys(values).length === 0) {
        return existing;
      }
      const [updated] = await tx
        .update(billingSubscriptions)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(billingSubscriptions.id, existing.id))
        .returning();
      return updated ?? existing;
  }

  /**
   * Renewal id is the id of the first attempt and must not create a second
   * financial operation. Amount/currency are write-once; attempts may only
   * grow; unknown can become failed/succeeded and failed can later succeed
   * with the real charge time. Once succeeded, status and time are immutable.
   * Correlation ids can be filled but never cleared or changed.
   */
  async upsertRenewal(
    input: UpsertRenewalInput,
  ): Promise<typeof billingRenewals.$inferSelect> {
    return this.database.db.transaction((tx) =>
      this.upsertRenewalInTransaction(tx, input),
    );
  }

  async upsertRenewalInTransaction(
    tx: BillingTransaction,
    input: UpsertRenewalInput,
  ): Promise<typeof billingRenewals.$inferSelect> {
      const [created] = await tx
        .insert(billingRenewals)
        .values({
          accountId: input.accountId ?? null,
          provider: input.provider,
          providerRenewalId: input.providerRenewalId,
          subscriptionId: input.subscriptionId ?? null,
          status: input.status,
          amountMinor: input.amountMinor,
          currency: input.currency,
          attempts: input.attempts,
          occurredAt: input.occurredAt,
        })
        .onConflictDoNothing()
        .returning();
      if (created) {
        return created;
      }

      const [existing] = await tx
        .select()
        .from(billingRenewals)
        .where(
          and(
            eq(billingRenewals.provider, input.provider),
            eq(billingRenewals.providerRenewalId, input.providerRenewalId),
          ),
        )
        .for('update');
      if (!existing) {
        throw new Error('Could not create or find the renewal');
      }
      if (
        existing.amountMinor !== input.amountMinor ||
        existing.currency !== input.currency
      ) {
        throw new ConflictException(
          'Renewal amount and currency cannot be changed',
        );
      }
      if (
        existing.status === 'succeeded' &&
        !sameDate(existing.occurredAt, input.occurredAt)
      ) {
        throw new ConflictException(
          'A succeeded renewal time cannot be changed',
        );
      }

      const values: Partial<typeof billingRenewals.$inferInsert> = {};
      if (
        existing.status !== 'succeeded' &&
        input.status !== 'unknown' &&
        !sameDate(existing.occurredAt, input.occurredAt)
      ) {
        values.occurredAt = input.occurredAt;
      }
      if (input.accountId !== undefined && input.accountId !== null) {
        if (existing.accountId === null) {
          values.accountId = input.accountId;
        } else if (existing.accountId !== input.accountId) {
          throw new ConflictException('Renewal account cannot be changed');
        }
      }
      if (
        input.subscriptionId !== undefined &&
        input.subscriptionId !== null
      ) {
        if (existing.subscriptionId === null) {
          values.subscriptionId = input.subscriptionId;
        } else if (existing.subscriptionId !== input.subscriptionId) {
          throw new ConflictException(
            'Renewal subscription cannot be changed',
          );
        }
      }
      if (input.status !== existing.status) {
        if (!renewalTransitionAllowed(existing.status, input.status)) {
          throw new ConflictException(
            `Renewal status cannot move from ${existing.status} to ${input.status}`,
          );
        }
        values.status = input.status;
      }
      if (input.attempts > existing.attempts) {
        values.attempts = input.attempts;
      }

      if (Object.keys(values).length === 0) {
        return existing;
      }
      const [updated] = await tx
        .update(billingRenewals)
        .set({ ...values, updatedAt: new Date() })
        .where(eq(billingRenewals.id, existing.id))
        .returning();
      return updated ?? existing;
  }

  async recordPayment(input: RecordPaymentInput): Promise<{
    payment: typeof billingPayments.$inferSelect;
    created: boolean;
  }> {
    return this.database.db.transaction((tx) =>
      this.recordPaymentInTransaction(tx, input),
    );
  }

  async recordPaymentInTransaction(
    tx: BillingTransaction,
    input: RecordPaymentInput,
  ): Promise<{
    payment: typeof billingPayments.$inferSelect;
    created: boolean;
  }> {
    if (
      (input.paymentIntentId ?? null) === null &&
      (input.renewalId ?? null) === null
    ) {
      throw new BadRequestException(
        'A payment requires a payment intent or a renewal',
      );
    }
    const [created] = await tx
      .insert(billingPayments)
      .values({
        accountId: input.accountId,
        provider: input.provider,
        paymentIntentId: input.paymentIntentId ?? null,
        renewalId: input.renewalId ?? null,
        subscriptionId: input.subscriptionId ?? null,
        amountMinor: input.amountMinor,
        currency: input.currency,
        paidAt: input.paidAt,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return { payment: created, created: true };
    }

    const [existing] = await tx
      .select()
      .from(billingPayments)
      .where(
        input.paymentIntentId
          ? eq(billingPayments.paymentIntentId, input.paymentIntentId)
          : eq(billingPayments.renewalId, input.renewalId ?? ''),
      );
    if (!existing) {
      throw new Error('Could not create or find the payment');
    }
    return { payment: existing, created: false };
  }

  async recordPaidPeriod(input: RecordPaidPeriodInput): Promise<{
    period: typeof billingPaidPeriods.$inferSelect;
    created: boolean;
  }> {
    return this.database.db.transaction((tx) =>
      this.recordPaidPeriodInTransaction(tx, input),
    );
  }

  async recordPaidPeriodInTransaction(
    tx: BillingTransaction,
    input: RecordPaidPeriodInput,
  ): Promise<{
    period: typeof billingPaidPeriods.$inferSelect;
    created: boolean;
  }> {
    if (
      (input.paymentId ?? null) === null &&
      (input.renewalId ?? null) === null
    ) {
      throw new BadRequestException(
        'A paid period requires a payment or a renewal',
      );
    }
    const [created] = await tx
      .insert(billingPaidPeriods)
      .values({
        accountId: input.accountId,
        subscriptionId: input.subscriptionId ?? null,
        paymentId: input.paymentId ?? null,
        renewalId: input.renewalId ?? null,
        startAt: input.startAt,
        endAt: input.endAt,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return { period: created, created: true };
    }

    const [existing] = await tx
      .select()
      .from(billingPaidPeriods)
      .where(
        input.paymentId
          ? eq(billingPaidPeriods.paymentId, input.paymentId)
          : eq(billingPaidPeriods.renewalId, input.renewalId ?? ''),
      );
    if (!existing) {
      throw new Error('Could not create or find the paid period');
    }
    return { period: existing, created: false };
  }

  async appendFinancialEvent(input: AppendFinancialEventInput): Promise<{
    event: typeof billingFinancialEvents.$inferSelect;
    created: boolean;
  }> {
    return this.database.db.transaction((tx) =>
      this.appendFinancialEventInTransaction(tx, input),
    );
  }

  async appendFinancialEventInTransaction(
    tx: BillingTransaction,
    input: AppendFinancialEventInput,
  ): Promise<{
    event: typeof billingFinancialEvents.$inferSelect;
    created: boolean;
  }> {
    const [created] = await tx
      .insert(billingFinancialEvents)
      .values({
        accountId: input.accountId ?? null,
        provider: input.provider,
        providerEventId: input.providerEventId ?? null,
        dedupeKey: input.dedupeKey,
        type: input.type,
        paymentId: input.paymentId ?? null,
        paymentIntentId: input.paymentIntentId ?? null,
        subscriptionId: input.subscriptionId ?? null,
        renewalId: input.renewalId ?? null,
        amountMinor: input.amountMinor ?? null,
        currency: input.currency ?? null,
        occurredAt: input.occurredAt,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return { event: created, created: true };
    }

    const [existing] = await tx
      .select()
      .from(billingFinancialEvents)
      .where(eq(billingFinancialEvents.dedupeKey, input.dedupeKey));
    if (!existing) {
      throw new Error('Could not create or find the financial event');
    }
    return { event: existing, created: false };
  }

  async findPaymentIntentByIdInTransaction(
    tx: BillingTransaction,
    id: string,
  ): Promise<typeof billingPaymentIntents.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingPaymentIntents)
      .where(eq(billingPaymentIntents.id, id));
    return row;
  }

  async findPaymentIntentByProviderPaymentIntentIdInTransaction(
    tx: BillingTransaction,
    provider: string,
    providerPaymentIntentId: string,
  ): Promise<typeof billingPaymentIntents.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingPaymentIntents)
      .where(
        and(
          eq(billingPaymentIntents.provider, provider),
          eq(
            billingPaymentIntents.providerPaymentIntentId,
            providerPaymentIntentId,
          ),
        ),
      );
    return row;
  }

  async findPaymentByPaymentIntentId(
    paymentIntentId: string,
  ): Promise<typeof billingPayments.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingPayments)
      .where(eq(billingPayments.paymentIntentId, paymentIntentId));
    return row;
  }

  async findPaidPeriodByPaymentId(
    paymentId: string,
  ): Promise<typeof billingPaidPeriods.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingPaidPeriods)
      .where(eq(billingPaidPeriods.paymentId, paymentId));
    return row;
  }

  async findPaymentByPaymentIntentIdInTransaction(
    tx: BillingTransaction,
    paymentIntentId: string,
  ): Promise<typeof billingPayments.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingPayments)
      .where(eq(billingPayments.paymentIntentId, paymentIntentId));
    return row;
  }

  async findPaidPeriodByPaymentIdInTransaction(
    tx: BillingTransaction,
    paymentId: string,
  ): Promise<typeof billingPaidPeriods.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingPaidPeriods)
      .where(eq(billingPaidPeriods.paymentId, paymentId));
    return row;
  }

  async cancelPaidPeriodInTransaction(
    tx: BillingTransaction,
    periodId: string,
    cancelledAt: Date,
  ): Promise<typeof billingPaidPeriods.$inferSelect | undefined> {
    const [existing] = await tx
      .select()
      .from(billingPaidPeriods)
      .where(eq(billingPaidPeriods.id, periodId))
      .for('update');
    if (!existing) {
      return undefined;
    }
    if (existing.status === 'cancelled') {
      return existing;
    }
    const [updated] = await tx
      .update(billingPaidPeriods)
      .set({ status: 'cancelled', cancelledAt })
      .where(eq(billingPaidPeriods.id, periodId))
      .returning();
    return updated ?? existing;
  }

  async findActiveLavaSubscriptions(
    accountId: string,
  ): Promise<(typeof billingSubscriptions.$inferSelect)[]> {
    return this.database.db
      .select()
      .from(billingSubscriptions)
      .where(
        and(
          eq(billingSubscriptions.accountId, accountId),
          eq(billingSubscriptions.provider, 'lava'),
          eq(billingSubscriptions.status, 'active'),
        ),
      );
  }

  async findSubscriptionByProviderSubscriptionIdInTransaction(
    tx: BillingTransaction,
    provider: string,
    providerSubscriptionId: string,
  ): Promise<typeof billingSubscriptions.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingSubscriptions)
      .where(
        and(
          eq(billingSubscriptions.provider, provider),
          eq(
            billingSubscriptions.providerSubscriptionId,
            providerSubscriptionId,
          ),
        ),
      );
    return row;
  }

  async findActiveSubscriptionsForDeletedAccounts(
    limit = 50,
  ): Promise<(typeof billingSubscriptions.$inferSelect)[]> {
    const rows = await this.database.db
      .select({ subscription: billingSubscriptions })
      .from(billingSubscriptions)
      .innerJoin(users, eq(users.id, billingSubscriptions.accountId))
      .where(
        and(
          eq(billingSubscriptions.provider, 'lava'),
          eq(billingSubscriptions.status, 'active'),
          isNull(billingSubscriptions.cancelledAt),
          eq(users.status, 'deleted'),
        ),
      )
      .limit(limit);
    return rows.map((row) => row.subscription);
  }

  async findFutureActivePaidPeriods(
    accountId: string,
    after: Date,
  ): Promise<(typeof billingPaidPeriods.$inferSelect)[]> {
    return this.database.db
      .select()
      .from(billingPaidPeriods)
      .where(
        and(
          eq(billingPaidPeriods.accountId, accountId),
          eq(billingPaidPeriods.status, 'active'),
          sql`${billingPaidPeriods.startAt} > ${after}`,
        ),
      )
      .orderBy(billingPaidPeriods.startAt);
  }

  async isAccountActiveInTransaction(
    tx: BillingTransaction,
    accountId: string,
  ): Promise<boolean> {
    const [account] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, accountId));
    return account?.status === 'active';
  }

  async findSubscriptionByIdInTransaction(
    tx: BillingTransaction,
    id: string,
  ): Promise<typeof billingSubscriptions.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.id, id));
    return row;
  }

  async findPaidPeriodByRenewalIdInTransaction(
    tx: BillingTransaction,
    renewalId: string,
  ): Promise<typeof billingPaidPeriods.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingPaidPeriods)
      .where(eq(billingPaidPeriods.renewalId, renewalId));
    return row;
  }

  async latestPaidPeriodEndInTransaction(
    tx: BillingTransaction,
    accountId: string,
  ): Promise<Date | null> {
    const [row] = await tx
      .select({ endAt: billingPaidPeriods.endAt })
      .from(billingPaidPeriods)
      .where(
        and(
          eq(billingPaidPeriods.accountId, accountId),
          eq(billingPaidPeriods.status, 'active'),
        ),
      )
      .orderBy(desc(billingPaidPeriods.endAt))
      .limit(1);
    return row?.endAt ?? null;
  }

  async lockPaidPeriodsInTransaction(
    tx: BillingTransaction,
    accountId: string,
  ): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`mlmvpn:paid-periods:${accountId}`}))`,
    );
  }

  async findPaymentIntentById(
    id: string,
  ): Promise<typeof billingPaymentIntents.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingPaymentIntents)
      .where(eq(billingPaymentIntents.id, id));
    return row;
  }

  async findSubscriptionById(
    id: string,
  ): Promise<typeof billingSubscriptions.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingSubscriptions)
      .where(eq(billingSubscriptions.id, id));
    return row;
  }

  async findPaymentIntentByProviderPaymentIntentId(
    provider: string,
    providerPaymentIntentId: string,
  ): Promise<typeof billingPaymentIntents.$inferSelect | undefined> {
    return this.findPaymentIntentByProvider(provider, providerPaymentIntentId);
  }

  async findSubscriptionByProviderSubscriptionId(
    provider: string,
    providerSubscriptionId: string,
  ): Promise<typeof billingSubscriptions.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingSubscriptions)
      .where(
        and(
          eq(billingSubscriptions.provider, provider),
          eq(billingSubscriptions.providerSubscriptionId, providerSubscriptionId),
        ),
      );
    return row;
  }

  async findRenewalByProviderRenewalId(
    provider: string,
    providerRenewalId: string,
  ): Promise<typeof billingRenewals.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingRenewals)
      .where(
        and(
          eq(billingRenewals.provider, provider),
          eq(billingRenewals.providerRenewalId, providerRenewalId),
        ),
      );
    return row;
  }

  private async assertPaymentIntentMatches(
    existing: typeof billingPaymentIntents.$inferSelect,
    input: CreatePaymentIntentInput,
  ): Promise<void> {
    if (
      existing.accountId !== input.accountId ||
      existing.provider !== input.provider ||
      existing.amountMinor !== input.amountMinor ||
      existing.currency !== input.currency ||
      existing.type !== input.type
    ) {
      throw new ConflictException(
        'Idempotency key or provider payment intent id belongs to a different payment intent',
      );
    }
    if (
      existing.offerId !== null &&
      input.offerId !== null &&
      input.offerId !== undefined &&
      existing.offerId !== input.offerId
    ) {
      throw new ConflictException('Payment intent offer does not match');
    }
    if (
      existing.providerPaymentIntentId !== null &&
      input.providerPaymentIntentId !== null &&
      input.providerPaymentIntentId !== undefined &&
      existing.providerPaymentIntentId !== input.providerPaymentIntentId
    ) {
      throw new ConflictException(
        'Provider payment intent id does not match the existing intent',
      );
    }
    if (input.providerPaymentIntentId) {
      const byProvider = await this.findPaymentIntentByProvider(
        existing.provider,
        input.providerPaymentIntentId,
      );
      if (byProvider && byProvider.id !== existing.id) {
        throw new ConflictException(
          'Provider payment intent id belongs to another intent',
        );
      }
    }
  }

  async findPaymentIntentByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<typeof billingPaymentIntents.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingPaymentIntents)
      .where(eq(billingPaymentIntents.idempotencyKey, idempotencyKey));
    return row;
  }

  private async findPaymentIntentByProvider(
    provider: string,
    providerPaymentIntentId: string,
  ): Promise<typeof billingPaymentIntents.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingPaymentIntents)
      .where(
        and(
          eq(billingPaymentIntents.provider, provider),
          eq(
            billingPaymentIntents.providerPaymentIntentId,
            providerPaymentIntentId,
          ),
        ),
      );
    return row;
  }
}
