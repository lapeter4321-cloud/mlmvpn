import { ConflictException, Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import type { LavaWebhookEnvelope } from './lava-webhook.service.js';
import { LavaClient } from './lava/lava.client.js';
import type {
  LavaCallResult,
  LavaSubscription,
} from './lava/lava.types.js';
import { BillingAdjustmentService } from './billing-adjustment.service.js';
import { BillingRepository } from './billing.repository.js';
import { toMinorUnits } from './money.js';
import { PaidPeriodService } from './paid-period.service.js';
import { reconciliationTasks, webhookEvents } from './schema.js';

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

function transientProviderRead(
  result: LavaCallResult<unknown>,
): boolean {
  if (result.status === 'unknown') {
    return true;
  }
  if (result.status !== 'rejected') {
    return false;
  }
  return (
    result.error.kind === 'not_found' ||
    result.error.kind === 'rate_limited' ||
    result.error.kind === 'unavailable' ||
    result.error.kind === 'network'
  );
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
    private readonly database: DatabaseService,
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
        await this.paymentFailed(envelope, object);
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
    await this.clearTask('payment_intent', intent.id);
    await this.clearTask('payment_intent_pending', intent.id);
  }

  private async paymentFailed(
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
    const read = await this.lava.getPaymentIntent(providerIntentId);
    if (read.status !== 'success') {
      if (transientProviderRead(read)) {
        throw new Error('payment_intent_state_not_available_yet');
      }
      throw new WebhookProcessingIncident('payment_intent_read_failed', {
        providerPaymentIntentId: providerIntentId,
        readStatus: read.status,
        kind: read.error.kind,
      });
    }
    if (read.data.status === 'COMPLETED') {
      await this.paymentSuccess(envelope, {
        id: read.data.id,
        subscriptionId: read.data.subscriptionId,
        amount: read.data.amount,
        processedAt: read.data.processedAt,
      });
      return;
    }
    if (read.data.status === 'FAILED' || read.data.status === 'CANCELLED') {
      const occurredAt =
        date(read.data.processedAt) ??
        date(read.data.createdAt) ??
        date(envelope.createdAt) ??
        new Date();
      await this.database.db.transaction(async (tx) => {
        await this.billing.updatePaymentIntentInTransaction(tx, intent.id, {
          status: read.data.status === 'FAILED' ? 'failed' : 'cancelled',
        });
        await this.billing.appendFinancialEventInTransaction(tx, {
          accountId: intent.accountId,
          provider: intent.provider,
          providerEventId: envelope.eventId,
          dedupeKey: `lava:payment-failed:${intent.id}`,
          type: 'payment_failed',
          paymentIntentId: intent.id,
          amountMinor: intent.amountMinor,
          currency: intent.currency,
          occurredAt,
        });
      });
      await this.clearTask('payment_intent', intent.id);
      await this.clearTask('payment_intent_pending', intent.id);
      return;
    }
    // A failure event arriving before Lava has settled the intent must not
    // terminally close it; keep the inbox row pending for a later read.
    throw new Error('payment_intent_state_not_settled_yet');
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
        if (transientProviderRead(read)) {
          throw new Error('renewal_provider_state_not_available_yet');
        }
        throw new WebhookProcessingIncident('renewal_read_failed', {
          providerRenewalId,
          readStatus: read.status,
          kind: read.error.kind,
        });
      }
      providerSubscriptionId ??= read.data.subscriptionId;
      providerAmount ??= read.data.amount;
      attempts ??= read.data.attempts?.count;
      occurredAt ??= date(read.data.processedAt) ?? date(read.data.createdAt);
    }
    if (!providerSubscriptionId) {
      // The provider may publish the subscription correlation a little later.
      // Keep the event pending so the worker can retry the read.
      throw new Error('renewal_subscription_not_published_yet');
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
    if (!rechargedMinor || !rechargedCurrency) {
      throw new WebhookProcessingIncident('renewal_amount_missing', {
        providerRenewalId,
      });
    }
    if (!occurredAt) {
      throw new Error('renewal_time_not_available_yet');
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
    await this.clearTask('missed_renewal', subscription.id);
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
    const eventAmount = amountMinor(object.amount);
    const eventCurrency = currency(object.amount);
    const amountPair =
      eventAmount !== null && eventCurrency !== null
        ? { amountMinor: eventAmount, currency: eventCurrency }
        : {};
    const eventType: 'subscription_expired' | 'subscription_cancelled' =
      envelope.eventType === 'subscription.expired'
        ? 'subscription_expired'
        : 'subscription_cancelled';
    const occurredAt =
      (envelope.eventType === 'subscription.cancelled'
        ? date(object.cancelledAt) ?? date(envelope.createdAt)
        : date(envelope.createdAt)) ?? new Date();
    const eventInput = {
      accountId: existing.accountId,
      provider: existing.provider,
      providerEventId: envelope.eventId,
      dedupeKey: `lava:${eventType}:${existing.id}`,
      type: eventType,
      subscriptionId: existing.id,
      ...amountPair,
      occurredAt,
    };
    try {
      await this.database.db.transaction(async (tx) => {
        await this.billing.upsertSubscriptionInTransaction(tx, {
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
        await this.billing.appendFinancialEventInTransaction(tx, eventInput);
      });
    } catch (error) {
      if (!(error instanceof ConflictException)) {
        throw error;
      }
      // A late cancelled/expired webhook can arrive after the terminal state
      // was already reached. The state must not regress, but the provider's
      // lifecycle evidence is still recorded idempotently.
      await this.billing.appendFinancialEvent(eventInput);
    }
    await this.clearTask('missed_renewal', existing.id);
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
    const intent = await this.billing.findPaymentIntentByProviderPaymentIntentId(
      'lava',
      providerPaymentIntentId,
    );
    const payment = intent
      ? await this.billing.findPaymentByPaymentIntentId(intent.id)
      : undefined;
    const period = payment
      ? await this.billing.findPaidPeriodByPaymentId(payment.id)
      : undefined;
    if (!intent || !payment || !period) {
      // Refunds can be delivered before the payment event. Keep the event
      // pending and retry rather than consuming it with no period to cancel.
      throw new Error('refund_payment_not_recorded_yet');
    }
    await this.adjustments.applyRefundEvent({
      provider: 'lava',
      providerPaymentIntentId,
      providerEventId: envelope.eventId,
      type,
      occurredAt,
    });
  }

  private async clearTask(
    taskType: string,
    entityId: string,
  ): Promise<void> {
    await this.database.db
      .delete(reconciliationTasks)
      .where(
        and(
          eq(reconciliationTasks.taskType, taskType),
          eq(reconciliationTasks.entityId, entityId),
        ),
      );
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
    const intent = await this.billing.findPaymentIntentByProviderPaymentIntentId(
      'lava',
      providerPaymentIntentId,
    );
    const payment = intent
      ? await this.billing.findPaymentByPaymentIntentId(intent.id)
      : undefined;
    if (!intent || !payment) {
      throw new Error('chargeback_payment_not_recorded_yet');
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
