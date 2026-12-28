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
  billingFinancialEvents,
  billingPaidPeriods,
  billingPayments,
} from './schema.js';

export interface RefundEventInput {
  provider: string;
  providerPaymentIntentId: string;
  providerEventId: string;
  type: 'FULL' | 'PARTIAL';
  occurredAt: Date;
}

export interface RefundEventResult {
  payment: typeof billingPayments.$inferSelect;
  period: typeof billingPaidPeriods.$inferSelect;
  cancelled: boolean;
  event: typeof billingFinancialEvents.$inferSelect;
}

export interface ChargebackEventInput {
  provider: string;
  providerPaymentIntentId: string;
  providerEventId: string;
  stage: 'initiated' | 'confirmed';
  occurredAt: Date;
}

export interface ChargebackEventResult {
  payment: typeof billingPayments.$inferSelect;
  period: typeof billingPaidPeriods.$inferSelect | null;
  cancelled: boolean;
  event: typeof billingFinancialEvents.$inferSelect;
}

function requireValidDate(value: Date, field: string): void {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new BadRequestException(`${field} must be a valid timestamp`);
  }
}

function requireEventId(value: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BadRequestException('Provider event id is required');
  }
  return value.trim();
}

/**
 * Applies refund/chargeback events to paid periods.
 *
 * A full refund is accepted only before the period starts and cancels that
 * period. A partial refund is not supported. chargeback.initiated records the
 * dispute without changing access; a confirmed chargeback cancels the period
 * even if it has already started. Every period change triggers qualification
 * recalculation through the real FundingFactPort.
 */
@Injectable()
export class BillingAdjustmentService {
  constructor(
    private readonly database: DatabaseService,
    private readonly billing: BillingRepository,
    private readonly referrals: ReferralService,
  ) {}

  async applyRefundEvent(input: RefundEventInput): Promise<RefundEventResult> {
    requireValidDate(input.occurredAt, 'occurredAt');
    const eventId = requireEventId(input.providerEventId);
    if (input.type !== 'FULL') {
      throw new ConflictException('Partial refunds are not supported');
    }

    const result = await this.database.db.transaction(async (tx) => {
      const intent =
        await this.billing.findPaymentIntentByProviderPaymentIntentIdInTransaction(
          tx,
          input.provider,
          input.providerPaymentIntentId,
        );
      if (!intent) {
        throw new NotFoundException('Payment intent not found');
      }
      await this.billing.lockPaidPeriodsInTransaction(tx, intent.accountId);
      const payment =
        await this.billing.findPaymentByPaymentIntentIdInTransaction(
          tx,
          intent.id,
        );
      if (!payment) {
        throw new NotFoundException('Payment not found');
      }
      const period =
        await this.billing.findPaidPeriodByPaymentIdInTransaction(
          tx,
          payment.id,
        );
      if (!period) {
        throw new NotFoundException('Paid period not found');
      }
      if (period.startAt.getTime() <= input.occurredAt.getTime()) {
        throw new ConflictException(
          'Full refund is allowed only before the paid period starts',
        );
      }
      const cancelledPeriod =
        period.status === 'active'
          ? await this.billing.cancelPaidPeriodInTransaction(
              tx,
              period.id,
              input.occurredAt,
            )
          : period;
      if (!cancelledPeriod) {
        throw new NotFoundException('Paid period not found');
      }
      const event = await this.billing.appendFinancialEventInTransaction(tx, {
        accountId: intent.accountId,
        provider: input.provider,
        providerEventId: eventId,
        dedupeKey: `lava:refund:${eventId}`,
        type: 'refund_succeeded',
        paymentId: payment.id,
        paymentIntentId: intent.id,
        subscriptionId: period.subscriptionId,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        occurredAt: input.occurredAt,
      });
      return {
        payment,
        period: cancelledPeriod,
        cancelled: period.status === 'active',
        event: event.event,
      };
    });
    await this.referrals.recalculateForFundingChange(result.payment.accountId);
    return result;
  }

  async applyChargebackEvent(
    input: ChargebackEventInput,
  ): Promise<ChargebackEventResult> {
    requireValidDate(input.occurredAt, 'occurredAt');
    const eventId = requireEventId(input.providerEventId);

    const result = await this.database.db.transaction(async (tx) => {
      const intent =
        await this.billing.findPaymentIntentByProviderPaymentIntentIdInTransaction(
          tx,
          input.provider,
          input.providerPaymentIntentId,
        );
      if (!intent) {
        throw new NotFoundException('Payment intent not found');
      }
      await this.billing.lockPaidPeriodsInTransaction(tx, intent.accountId);
      const payment =
        await this.billing.findPaymentByPaymentIntentIdInTransaction(
          tx,
          intent.id,
        );
      if (!payment) {
        throw new NotFoundException('Payment not found');
      }
      const period =
        await this.billing.findPaidPeriodByPaymentIdInTransaction(
          tx,
          payment.id,
        );

      if (input.stage === 'initiated') {
        const event = await this.billing.appendFinancialEventInTransaction(tx, {
          accountId: intent.accountId,
          provider: input.provider,
          providerEventId: eventId,
          dedupeKey: `lava:chargeback:${eventId}:initiated`,
          type: 'chargeback_initiated',
          paymentId: payment.id,
          paymentIntentId: intent.id,
          subscriptionId: period?.subscriptionId ?? null,
          amountMinor: payment.amountMinor,
          currency: payment.currency,
          occurredAt: input.occurredAt,
        });
        return {
          payment,
          period: period ?? null,
          cancelled: false,
          event: event.event,
        };
      }

      const cancelledPeriod =
        period?.status === 'active'
          ? await this.billing.cancelPaidPeriodInTransaction(
              tx,
              period.id,
              input.occurredAt,
            )
          : period;
      const event = await this.billing.appendFinancialEventInTransaction(tx, {
        accountId: intent.accountId,
        provider: input.provider,
        providerEventId: eventId,
        dedupeKey: `lava:chargeback:${eventId}:confirmed`,
        type: 'chargeback_confirmed',
        paymentId: payment.id,
        paymentIntentId: intent.id,
        subscriptionId: period?.subscriptionId ?? null,
        amountMinor: payment.amountMinor,
        currency: payment.currency,
        occurredAt: input.occurredAt,
      });
      return {
        payment,
        period: cancelledPeriod ?? null,
        cancelled: period?.status === 'active',
        event: event.event,
      };
    });
    if (input.stage === 'confirmed') {
      await this.referrals.recalculateForFundingChange(result.payment.accountId);
    }
    return result;
  }
}
