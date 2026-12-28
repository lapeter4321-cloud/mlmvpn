import { BadRequestException, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import {
  billingFinancialEvents,
  billingPaidPeriods,
  billingPayments,
  billingPaymentIntents,
  billingRenewals,
  billingSubscriptions,
} from './schema.js';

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

@Injectable()
export class BillingRepository {
  constructor(private readonly database: DatabaseService) {}

  async createPaymentIntent(input: CreatePaymentIntentInput): Promise<{
    paymentIntent: typeof billingPaymentIntents.$inferSelect;
    created: boolean;
  }> {
    const [created] = await this.database.db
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

    const byKey = await this.findPaymentIntentByIdempotencyKey(
      input.idempotencyKey,
    );
    if (byKey) {
      return { paymentIntent: byKey, created: false };
    }
    if (input.providerPaymentIntentId) {
      const [byProvider] = await this.database.db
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
        return { paymentIntent: byProvider, created: false };
      }
    }
    throw new Error('Could not create or find the payment intent');
  }

  async updatePaymentIntent(
    id: string,
    patch: UpdatePaymentIntentInput,
  ): Promise<typeof billingPaymentIntents.$inferSelect> {
    const values: Partial<typeof billingPaymentIntents.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (patch.providerPaymentIntentId !== undefined) {
      values.providerPaymentIntentId = patch.providerPaymentIntentId;
    }
    if (patch.status !== undefined) {
      values.status = patch.status;
    }
    if (patch.paymentUrl !== undefined) {
      values.paymentUrl = patch.paymentUrl;
    }
    const [updated] = await this.database.db
      .update(billingPaymentIntents)
      .set(values)
      .where(eq(billingPaymentIntents.id, id))
      .returning();
    if (!updated) {
      throw new BadRequestException('Payment intent not found');
    }
    return updated;
  }

  async upsertSubscription(
    input: UpsertSubscriptionInput,
  ): Promise<typeof billingSubscriptions.$inferSelect> {
    const [created] = await this.database.db
      .insert(billingSubscriptions)
      .values({
        accountId: input.accountId,
        provider: input.provider,
        providerSubscriptionId: input.providerSubscriptionId,
        offerId: input.offerId ?? null,
        firstPaymentIntentId: input.firstPaymentIntentId ?? null,
        status: input.status ?? 'active',
        accessEndsAt: input.accessEndsAt ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return created;
    }

    const [existing] = await this.database.db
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
      );
    if (!existing) {
      throw new Error('Could not create or find the subscription');
    }
    const [updated] = await this.database.db
      .update(billingSubscriptions)
      .set({
        offerId:
          input.offerId !== undefined ? input.offerId : existing.offerId,
        firstPaymentIntentId:
          input.firstPaymentIntentId !== undefined
            ? input.firstPaymentIntentId
            : existing.firstPaymentIntentId,
        status: input.status ?? existing.status,
        accessEndsAt:
          input.accessEndsAt !== undefined
            ? input.accessEndsAt
            : existing.accessEndsAt,
        updatedAt: new Date(),
      })
      .where(eq(billingSubscriptions.id, existing.id))
      .returning();
    return updated ?? existing;
  }

  async upsertRenewal(
    input: UpsertRenewalInput,
  ): Promise<typeof billingRenewals.$inferSelect> {
    const [created] = await this.database.db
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

    const [existing] = await this.database.db
      .select()
      .from(billingRenewals)
      .where(
        and(
          eq(billingRenewals.provider, input.provider),
          eq(billingRenewals.providerRenewalId, input.providerRenewalId),
        ),
      );
    if (!existing) {
      throw new Error('Could not create or find the renewal');
    }
    const [updated] = await this.database.db
      .update(billingRenewals)
      .set({
        accountId: input.accountId !== undefined ? input.accountId : existing.accountId,
        subscriptionId:
          input.subscriptionId !== undefined
            ? input.subscriptionId
            : existing.subscriptionId,
        status: input.status,
        amountMinor: input.amountMinor,
        currency: input.currency,
        attempts: input.attempts,
        occurredAt: input.occurredAt,
        updatedAt: new Date(),
      })
      .where(eq(billingRenewals.id, existing.id))
      .returning();
    return updated ?? existing;
  }

  async recordPayment(input: RecordPaymentInput): Promise<{
    payment: typeof billingPayments.$inferSelect;
    created: boolean;
  }> {
    if ((input.paymentIntentId ?? null) === null && (input.renewalId ?? null) === null) {
      throw new BadRequestException(
        'A payment requires a payment intent or a renewal',
      );
    }
    const [created] = await this.database.db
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

    const [existing] = await this.database.db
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
    if ((input.paymentId ?? null) === null && (input.renewalId ?? null) === null) {
      throw new BadRequestException(
        'A paid period requires a payment or a renewal',
      );
    }
    const [created] = await this.database.db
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

    const [existing] = await this.database.db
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
    const [created] = await this.database.db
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

    const [existing] = await this.database.db
      .select()
      .from(billingFinancialEvents)
      .where(eq(billingFinancialEvents.dedupeKey, input.dedupeKey));
    if (!existing) {
      throw new Error('Could not create or find the financial event');
    }
    return { event: existing, created: false };
  }

  private async findPaymentIntentByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<typeof billingPaymentIntents.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingPaymentIntents)
      .where(eq(billingPaymentIntents.idempotencyKey, idempotencyKey));
    return row;
  }
}
