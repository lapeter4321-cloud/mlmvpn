import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../db/database.service.js';
import { ReferralService } from '../referrals/referrals.service.js';
import { BillingRepository } from './billing.repository.js';
import {
  billingPaidPeriods,
  billingPayments,
  billingRenewals,
} from './schema.js';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface ManualSubscriptionInput {
  providerSubscriptionId: string;
  offerId?: string | null;
  status?: 'active' | 'cancelled' | 'failed' | 'expired' | 'unknown';
  accessEndsAt?: Date | null;
  nextChargeAt?: Date | null;
  cancelledAt?: Date | null;
}

export interface ConfirmManualPaymentInput {
  accountId: string;
  provider: string;
  paymentIntentId: string;
  amountMinor: number;
  currency: string;
  paidAt: Date;
  subscriptionId?: string | null;
  subscription?: ManualSubscriptionInput;
}

export interface ConfirmManualPaymentResult {
  payment: typeof billingPayments.$inferSelect;
  period: typeof billingPaidPeriods.$inferSelect;
  paymentCreated: boolean;
  periodCreated: boolean;
}

export interface ApplyRecurringRenewalInput {
  accountId: string;
  provider: string;
  subscriptionId: string;
  providerRenewalId: string;
  status: 'succeeded' | 'failed';
  amountMinor: number;
  currency: string;
  attempts: number;
  occurredAt: Date;
}

export interface ApplyRecurringRenewalResult {
  renewal: typeof billingRenewals.$inferSelect;
  payment: typeof billingPayments.$inferSelect | null;
  period: typeof billingPaidPeriods.$inferSelect | null;
  periodCreated: boolean;
}

function requireValidDate(value: Date, field: string): void {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new BadRequestException(`${field} must be a valid timestamp`);
  }
}

/**
 * Applies confirmed Lava payment facts to the paid-period model.
 *
 * Manual payments extend after the latest active period; recurring renewals
 * start at the actual charge time and never create an overlapping period.
 * An early recurring charge is rejected for reconciliation rather than
 * silently serialized or duplicated.
 */
@Injectable()
export class PaidPeriodService {
  constructor(
    private readonly database: DatabaseService,
    private readonly billing: BillingRepository,
    private readonly referrals: ReferralService,
  ) {}

  async confirmManualPayment(
    input: ConfirmManualPaymentInput,
  ): Promise<ConfirmManualPaymentResult> {
    requireValidDate(input.paidAt, 'paidAt');
    if (input.subscription && input.subscriptionId) {
      throw new BadRequestException(
        'Provide an existing subscriptionId or a subscription snapshot, not both',
      );
    }
    const result = await this.database.db.transaction(async (tx) => {
      await this.billing.lockPaidPeriodsInTransaction(tx, input.accountId);
      if (!(await this.billing.isAccountActiveInTransaction(tx, input.accountId))) {
        throw new ConflictException('Account is not active');
      }

      const intent =
        await this.billing.findPaymentIntentByIdInTransaction(
          tx,
          input.paymentIntentId,
        );
      if (!intent) {
        throw new NotFoundException('Payment intent not found');
      }
      if (
        intent.accountId !== input.accountId ||
        intent.provider !== input.provider ||
        intent.amountMinor !== input.amountMinor ||
        intent.currency !== input.currency
      ) {
        throw new ConflictException(
          'Payment does not match the stored payment intent',
        );
      }
      await this.billing.updatePaymentIntentInTransaction(tx, intent.id, {
        status: 'completed',
      });

      let subscriptionId = input.subscriptionId ?? null;
      if (input.subscription) {
        const subscription =
          await this.billing.upsertSubscriptionInTransaction(tx, {
            accountId: input.accountId,
            provider: input.provider,
            providerSubscriptionId:
              input.subscription.providerSubscriptionId,
            firstPaymentIntentId: input.paymentIntentId,
            ...(input.subscription.offerId !== undefined
              ? { offerId: input.subscription.offerId }
              : {}),
            ...(input.subscription.status !== undefined
              ? { status: input.subscription.status }
              : {}),
            ...(input.subscription.accessEndsAt !== undefined
              ? { accessEndsAt: input.subscription.accessEndsAt }
              : {}),
            ...(input.subscription.nextChargeAt !== undefined
              ? { nextChargeAt: input.subscription.nextChargeAt }
              : {}),
            ...(input.subscription.cancelledAt !== undefined
              ? { cancelledAt: input.subscription.cancelledAt }
              : {}),
          });
        subscriptionId = subscription.id;
      } else if (input.subscriptionId) {
        const subscription =
          await this.billing.findSubscriptionByIdInTransaction(
            tx,
            input.subscriptionId,
          );
        if (!subscription) {
          throw new NotFoundException('Subscription not found');
        }
        if (
          subscription.accountId !== input.accountId ||
          subscription.provider !== input.provider
        ) {
          throw new ConflictException(
            'Subscription does not belong to the payment account',
          );
        }
      }

      const payment = await this.billing.recordPaymentInTransaction(tx, {
        accountId: input.accountId,
        provider: input.provider,
        paymentIntentId: input.paymentIntentId,
        subscriptionId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        paidAt: input.paidAt,
      });
      if (payment.payment.accountId !== input.accountId) {
        throw new ConflictException(
          'Payment intent id belongs to another account',
        );
      }

      const latestEnd = await this.billing.latestPaidPeriodEndInTransaction(
        tx,
        input.accountId,
      );
      const startAt =
        latestEnd && latestEnd.getTime() > input.paidAt.getTime()
          ? latestEnd
          : input.paidAt;
      const endAt = new Date(startAt.getTime() + THIRTY_DAYS_MS);

      const period = await this.billing.recordPaidPeriodInTransaction(tx, {
        accountId: input.accountId,
        subscriptionId,
        paymentId: payment.payment.id,
        startAt,
        endAt,
      });
      await this.billing.appendFinancialEventInTransaction(tx, {
        accountId: input.accountId,
        provider: input.provider,
        dedupeKey: `lava:payment:${payment.payment.id}:succeeded`,
        type: 'payment_succeeded',
        paymentId: payment.payment.id,
        paymentIntentId: intent.id,
        subscriptionId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        occurredAt: input.paidAt,
      });
      return {
        payment: payment.payment,
        period: period.period,
        paymentCreated: payment.created,
        periodCreated: period.created,
      };
    });
    await this.referrals.recalculateForFundingChange(input.accountId);
    return result;
  }

  async applyRecurringRenewal(
    input: ApplyRecurringRenewalInput,
  ): Promise<ApplyRecurringRenewalResult> {
    requireValidDate(input.occurredAt, 'occurredAt');
    if (input.status !== 'succeeded' && input.status !== 'failed') {
      throw new BadRequestException('Unsupported renewal status');
    }

    const result = await this.database.db.transaction(async (tx) => {
      await this.billing.lockPaidPeriodsInTransaction(tx, input.accountId);
      if (!(await this.billing.isAccountActiveInTransaction(tx, input.accountId))) {
        throw new ConflictException('Account is not active');
      }

      const subscription =
        await this.billing.findSubscriptionByIdInTransaction(
          tx,
          input.subscriptionId,
        );
      if (!subscription) {
        throw new NotFoundException('Subscription not found');
      }
      if (
        subscription.accountId !== input.accountId ||
        subscription.provider !== input.provider
      ) {
        throw new ConflictException(
          'Subscription does not belong to the renewal account',
        );
      }

      const renewal = await this.billing.upsertRenewalInTransaction(tx, {
        accountId: input.accountId,
        provider: input.provider,
        providerRenewalId: input.providerRenewalId,
        subscriptionId: input.subscriptionId,
        status: input.status,
        amountMinor: input.amountMinor,
        currency: input.currency,
        attempts: input.attempts,
        occurredAt: input.occurredAt,
      });

      if (input.status === 'failed') {
        await this.billing.appendFinancialEventInTransaction(tx, {
          accountId: input.accountId,
          provider: input.provider,
          dedupeKey: `lava:renewal:${renewal.id}:failed`,
          type: 'renewal_failed',
          subscriptionId: input.subscriptionId,
          renewalId: renewal.id,
          amountMinor: input.amountMinor,
          currency: input.currency,
          occurredAt: input.occurredAt,
        });
        return {
          renewal,
          payment: null,
          period: null,
          periodCreated: false,
        };
      }

      const existingPeriod =
        await this.billing.findPaidPeriodByRenewalIdInTransaction(
          tx,
          renewal.id,
        );
      if (existingPeriod) {
        const payment = await this.billing.recordPaymentInTransaction(tx, {
          accountId: input.accountId,
          provider: input.provider,
          renewalId: renewal.id,
          subscriptionId: input.subscriptionId,
          amountMinor: input.amountMinor,
          currency: input.currency,
          paidAt: input.occurredAt,
        });
        await this.billing.appendFinancialEventInTransaction(tx, {
          accountId: input.accountId,
          provider: input.provider,
          dedupeKey: `lava:renewal:${renewal.id}:succeeded`,
          type: 'renewal_succeeded',
          paymentId: payment.payment.id,
          subscriptionId: input.subscriptionId,
          renewalId: renewal.id,
          amountMinor: input.amountMinor,
          currency: input.currency,
          occurredAt: input.occurredAt,
        });
        return {
          renewal,
          payment: payment.payment,
          period: existingPeriod,
          periodCreated: false,
        };
      }

      const latestEnd = await this.billing.latestPaidPeriodEndInTransaction(
        tx,
        input.accountId,
      );
      if (
        latestEnd &&
        latestEnd.getTime() > input.occurredAt.getTime()
      ) {
        throw new ConflictException(
          'Recurring renewal overlaps an existing paid period',
        );
      }

      const payment = await this.billing.recordPaymentInTransaction(tx, {
        accountId: input.accountId,
        provider: input.provider,
        renewalId: renewal.id,
        subscriptionId: input.subscriptionId,
        amountMinor: input.amountMinor,
        currency: input.currency,
        paidAt: input.occurredAt,
      });
      const period = await this.billing.recordPaidPeriodInTransaction(tx, {
        accountId: input.accountId,
        subscriptionId: input.subscriptionId,
        renewalId: renewal.id,
        startAt: input.occurredAt,
        endAt: new Date(input.occurredAt.getTime() + THIRTY_DAYS_MS),
      });
      await this.billing.appendFinancialEventInTransaction(tx, {
        accountId: input.accountId,
        provider: input.provider,
        dedupeKey: `lava:renewal:${renewal.id}:succeeded`,
        type: 'renewal_succeeded',
        paymentId: payment.payment.id,
        subscriptionId: input.subscriptionId,
        renewalId: renewal.id,
        amountMinor: input.amountMinor,
        currency: input.currency,
        occurredAt: input.occurredAt,
      });
      return {
        renewal,
        payment: payment.payment,
        period: period.period,
        periodCreated: period.created,
      };
    });
    if (input.status === 'succeeded') {
      await this.referrals.recalculateForFundingChange(input.accountId);
    }
    return result;
  }
}
