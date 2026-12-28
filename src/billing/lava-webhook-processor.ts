import { Injectable } from '@nestjs/common';
import type { LavaWebhookEnvelope } from './lava-webhook.service.js';
import { LavaClient } from './lava/lava.client.js';
import type { LavaSubscription } from './lava/lava.types.js';
import { BillingAdjustmentService } from './billing-adjustment.service.js';
import { BillingRepository } from './billing.repository.js';
import { toMinorUnits } from './money.js';
import { PaidPeriodService } from './paid-period.service.js';
import { webhookEvents } from './schema.js';

type WebhookEvent = typeof webhookEvents.$inferSelect;

export class WebhookProcessingIncident extends Error {
  constructor(
    readonly reason: string,
    readonly details: unknown = null,
  ) {
    super(reason);
    this.name = 'WebhookProcessingIncident';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function date(value: unknown): Date | null {
  if (typeof value !== 'string') {
    return null;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function amountMinor(value: unknown): number | null {
  const amount = record(value);
  const total = amount?.total;
  if (typeof total !== 'number' || !Number.isFinite(total)) {
    return null;
  }
  try {
    return toMinorUnits(total);
  } catch {
    return null;
  }
}

function currency(value: unknown): string | null {
  return text(record(value)?.currency);
}

function subscriptionStatus(
  value: string | null,
): 'active' | 'cancelled' | 'failed' | 'unknown' {
  switch (value?.toUpperCase()) {
    case 'ACTIVE':
      return 'active';
    case 'CANCELLED':
    case 'CANCELED':
      return 'cancelled';
    case 'FAILED':
      return 'failed';
    default:
      return 'unknown';
  }
}

function snapshot(subscription: LavaSubscription) {
  return {
    providerSubscriptionId: subscription.id,
    status: subscriptionStatus(subscription.status),
    accessEndsAt: date(subscription.accessEndsAt),
    nextChargeAt: date(subscription.nextChargeAt),
    cancelledAt: date(subscription.cancelledAt),
  };
}

/**
 * Maps a stored, signature-verified Lava v3 webhook to the ledger. Provider
 * reads needed to resolve missing correlation are reads only; no command is
 * retried here. Domain conflicts are returned to the worker as incidents.
 */
@Injectable()
export class LavaWebhookProcessor {
  constructor(
    private readonly billing: BillingRepository,
    private readonly periods: PaidPeriodService,
    private readonly adjustments: BillingAdjustmentService,
    private readonly lava: LavaClient,
  ) {}

  async apply(
    event: WebhookEvent,
    envelope: LavaWebhookEnvelope,
  ): Promise<void> {
    const object = record(envelope.data.object);
    if (!object) {
      throw new WebhookProcessingIncident('missing_object');
    }
    switch (envelope.eventType) {
      case 'payment.success':
        await this.paymentSuccess(envelope, object);
        return;
      case 'payment.failed':
        await this.paymentFailed(object);
        return;
      case 'subscription.recurring.payment.success':
        await this.renewal(envelope, object, 'succeeded');
        return;
      case 'subscription.recurring.payment.failed':
        await this.renewal(envelope, object, 'failed');
        return;
      case 'subscription.cancelled':
      case 'subscription.expired':
        await this.subscriptionEvent(envelope, object);
        return;
      case 'refund.success':
        await this.refund(envelope, object);
        return;
      case 'chargeback.initiated':
        await this.chargeback(envelope, object);
        return;
      case 'donation.success':
      case 'donation.failure':
        return;
      default:
        throw new WebhookProcessingIncident('unsupported_event_type', {
          eventType: envelope.eventType,
          eventId: event.id,
        });
    }
  }

  private async paymentSuccess(
    envelope: LavaWebhookEnvelope,
    object: Record<string, unknown>,
  ): Promise<void> {
    const providerIntentId = text(object.id);
    if (!providerIntentId) {
      throw new WebhookProcessingIncident('missing_payment_intent_id');
    }
    const intent = await this.billing.findPaymentIntentByProviderPaymentIntentId(
      'lava',
      providerIntentId,
    );
    if (!intent) {
      throw new WebhookProcessingIncident('payment_intent_not_found', {
        providerPaymentIntentId: providerIntentId,
      });
    }
    const paidAt =
      date(object.processedAt) ?? date(envelope.createdAt);
    if (!paidAt) {
      throw new WebhookProcessingIncident('missing_payment_time');
    }
    const paidAmount = amountMinor(object.amount);
    const paidCurrency = currency(object.amount);
    if (
      paidAmount === null ||
      paidCurrency === null ||
      paidAmount !== intent.amountMinor ||
      paidCurrency !== intent.currency
    ) {
      throw new WebhookProcessingIncident('payment_amount_mismatch', {
        providerPaymentIntentId: providerIntentId,
        expectedAmountMinor: intent.amountMinor,
        expectedCurrency: intent.currency,
        providerAmountMinor: paidAmount,
        providerCurrency: paidCurrency,
      });
    }
    const providerSubscriptionId = text(object.subscriptionId);
    let subscriptionId: string | null = null;
    let subscriptionSnapshot:
      | ReturnType<typeof snapshot>
      | undefined;
    if (providerSubscriptionId) {
      const existing =
        await this.billing.findSubscriptionByProviderSubscriptionId(
          'lava',
          providerSubscriptionId,
        );
      if (existing) {
        subscriptionId = existing.id;
      } else {
        const read = await this.lava.getSubscription(providerSubscriptionId);
        if (read.status === 'success') {
          subscriptionSnapshot = snapshot(read.data);
        } else {
          // The payment itself is already successful. Keep the subscription
          // unknown and let reconciliation resolve it instead of dropping the
          // first paid period.
          subscriptionSnapshot = {
            providerSubscriptionId,
            status: 'unknown',
            accessEndsAt: null,
            nextChargeAt: null,
            cancelledAt: null,
          };
        }
      }
    } else if (intent.type === 'subscription') {
      throw new WebhookProcessingIncident('subscription_id_missing');
    }
    await this.periods.confirmManualPayment({
      accountId: intent.accountId,
      provider: intent.provider,
      paymentIntentId: intent.id,
      amountMinor: intent.amountMinor,
      currency: intent.currency,
      paidAt,
      ...(subscriptionId ? { subscriptionId } : {}),
      ...(subscriptionSnapshot
        ? {
            subscription: {
              ...subscriptionSnapshot,
              offerId: intent.offerId,
            },
          }
        : {}),
    });
  }

  private async paymentFailed(
    object: Record<string, unknown>,
  ): Promise<void> {
    const providerIntentId = text(object.id);
    if (!providerIntentId) {
      throw new WebhookProcessingIncident('missing_payment_intent_id');
    }
    const intent = await this.billing.findPaymentIntentByProviderPaymentIntentId(
      'lava',
      providerIntentId,
    );
    if (!intent) {
      throw new WebhookProcessingIncident('payment_intent_not_found', {
        providerPaymentIntentId: providerIntentId,
      });
    }
    await this.billing.updatePaymentIntent(intent.id, { status: 'failed' });
  }

  private async renewal(
    envelope: LavaWebhookEnvelope,
    object: Record<string, unknown>,
    status: 'succeeded' | 'failed',
  ): Promise<void> {
    const providerRenewalId = text(object.id);
    if (!providerRenewalId) {
      throw new WebhookProcessingIncident('missing_renewal_id');
    }
    let providerSubscriptionId = text(object.subscriptionId);
    let providerAmount = object.amount;
    let attempts = record(object.attempts)?.count;
    let occurredAt = date(object.processedAt) ?? date(object.createdAt);
    if (!providerSubscriptionId || !occurredAt) {
      const read = await this.lava.getRenewal(providerRenewalId);
      if (read.status !== 'success') {
        throw new WebhookProcessingIncident('renewal_read_failed', {
          providerRenewalId,
          readStatus: read.status,
        });
      }
      providerSubscriptionId ??= read.data.subscriptionId;
      providerAmount ??= read.data.amount;
      attempts ??= read.data.attempts?.count;
      occurredAt ??= date(read.data.processedAt) ?? date(read.data.createdAt);
    }
    if (!providerSubscriptionId) {
      throw new WebhookProcessingIncident('renewal_subscription_missing', {
        providerRenewalId,
      });
    }
    const subscription =
      await this.billing.findSubscriptionByProviderSubscriptionId(
        'lava',
        providerSubscriptionId,
      );
    if (!subscription) {
      throw new WebhookProcessingIncident('renewal_subscription_not_found', {
        providerRenewalId,
        providerSubscriptionId,
      });
    }
    const rechargedMinor = amountMinor(providerAmount);
    const rechargedCurrency = currency(providerAmount);
    if (!rechargedMinor || !rechargedCurrency || !occurredAt) {
      throw new WebhookProcessingIncident('renewal_amount_or_time_missing', {
        providerRenewalId,
      });
    }
    await this.periods.applyRecurringRenewal({
      accountId: subscription.accountId,
      provider: subscription.provider,
      subscriptionId: subscription.id,
      providerRenewalId,
      status,
      amountMinor: rechargedMinor,
      currency: rechargedCurrency,
      attempts:
        typeof attempts === 'number' && Number.isInteger(attempts) && attempts >= 0
          ? attempts
          : 1,
      occurredAt,
    });
  }

  private async subscriptionEvent(
    envelope: LavaWebhookEnvelope,
    object: Record<string, unknown>,
  ): Promise<void> {
    const providerSubscriptionId = text(object.id);
    if (!providerSubscriptionId) {
      throw new WebhookProcessingIncident('missing_subscription_id');
    }
    const existing =
      await this.billing.findSubscriptionByProviderSubscriptionId(
        'lava',
        providerSubscriptionId,
      );
    if (!existing) {
      throw new WebhookProcessingIncident('subscription_not_found', {
        providerSubscriptionId,
      });
    }
    let status: 'active' | 'cancelled' | 'failed' | 'expired' | 'unknown';
    if (envelope.eventType === 'subscription.expired') {
      status = 'expired';
    } else {
      status = subscriptionStatus(text(object.status));
    }
    if (status === 'unknown') {
      throw new WebhookProcessingIncident('subscription_status_unknown', {
        providerSubscriptionId,
      });
    }
    const nextChargeAt = date(object.nextChargeAt);
    await this.billing.upsertSubscription({
      accountId: existing.accountId,
      provider: existing.provider,
      providerSubscriptionId,
      offerId: existing.offerId,
      firstPaymentIntentId: existing.firstPaymentIntentId,
      status,
      ...(date(object.accessEndsAt)
        ? { accessEndsAt: date(object.accessEndsAt) }
        : {}),
      ...(nextChargeAt ? { nextChargeAt } : {}),
      ...(envelope.eventType === 'subscription.cancelled' ||
      envelope.eventType === 'subscription.expired' ||
      (status === 'cancelled' && !nextChargeAt)
        ? { nextChargeAt: null }
        : {}),
      ...(date(object.cancelledAt)
        ? { cancelledAt: date(object.cancelledAt) }
        : {}),
    });
  }

  private async refund(
    envelope: LavaWebhookEnvelope,
    object: Record<string, unknown>,
  ): Promise<void> {
    const providerPaymentIntentId = text(object.paymentIntentId);
    const type = text(object.type);
    if (!providerPaymentIntentId || (type !== 'FULL' && type !== 'PARTIAL')) {
      throw new WebhookProcessingIncident('refund_correlation_missing');
    }
    const occurredAt = date(object.createdAt) ?? date(envelope.createdAt);
    if (!occurredAt) {
      throw new WebhookProcessingIncident('refund_time_missing');
    }
    await this.adjustments.applyRefundEvent({
      provider: 'lava',
      providerPaymentIntentId,
      providerEventId: envelope.eventId,
      type,
      occurredAt,
    });
  }

  private async chargeback(
    envelope: LavaWebhookEnvelope,
    object: Record<string, unknown>,
  ): Promise<void> {
    const providerPaymentIntentId = text(object.paymentIntentId);
    if (!providerPaymentIntentId) {
      throw new WebhookProcessingIncident('chargeback_correlation_missing');
    }
    const occurredAt = date(object.createdAt) ?? date(envelope.createdAt);
    if (!occurredAt) {
      throw new WebhookProcessingIncident('chargeback_time_missing');
    }
    await this.adjustments.applyChargebackEvent({
      provider: 'lava',
      providerPaymentIntentId,
      providerEventId: envelope.eventId,
      stage: 'initiated',
      occurredAt,
    });
  }
}
