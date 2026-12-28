import { HttpException, Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { ReferralService } from '../referrals/referrals.service.js';
import { accountQualification } from '../referrals/schema.js';
import { users } from '../users/schema.js';
import { BillingRepository } from './billing.repository.js';
import { IntegrationIncidentService } from './integration-incident.service.js';
import { LavaClient } from './lava/lava.client.js';
import type {
  LavaPaymentIntent,
  LavaSubscription,
} from './lava/lava.types.js';
import { toMinorUnits } from './money.js';
import { PaidPeriodService } from './paid-period.service.js';
import {
  billingPaymentIntents,
  billingRenewals,
  billingSubscriptions,
} from './schema.js';

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function date(value: unknown): Date | null {
  if (typeof value !== 'string') {
    return null;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : null;
}

function providerAmountMinor(intent: {
  amount: { total: number | null } | null;
}): number | null {
  const total = intent.amount?.total;
  if (typeof total !== 'number' || !Number.isFinite(total)) {
    return null;
  }
  try {
    return toMinorUnits(total);
  } catch {
    return null;
  }
}

function providerCurrency(intent: {
  amount: { currency: string | null } | null;
}): string | null {
  return text(intent.amount?.currency);
}

function mapPaymentType(
  type: LavaPaymentIntent['type'],
): 'one_time' | 'subscription' | null {
  return type === 'ONE_TIME'
    ? 'one_time'
    : type === 'SUBSCRIPTION'
      ? 'subscription'
      : null;
}

function mapPaymentStatus(
  status: LavaPaymentIntent['status'],
): 'pending' | 'failed' | 'cancelled' | null {
  switch (status) {
    case 'NEW':
    case 'PENDING':
      return 'pending';
    case 'FAILED':
      return 'failed';
    case 'CANCELLED':
      return 'cancelled';
    default:
      return null;
  }
}

function mapSubscriptionStatus(
  subscription: LavaSubscription,
): 'active' | 'cancelled' | 'failed' | null {
  switch (subscription.status) {
    case 'ACTIVE':
      return 'active';
    case 'CANCELLED':
      return 'cancelled';
    case 'FAILED':
      return 'failed';
    default:
      return null;
  }
}

/**
 * Read-only provider reconciliation. Unknown payment/renewal/subscription
 * rows are resolved through GET/search before any command is considered
 * again; unresolved discrepancies become durable integration incidents.
 */
@Injectable()
export class LavaReconciliationService {
  constructor(
    private readonly database: DatabaseService,
    private readonly billing: BillingRepository,
    private readonly periods: PaidPeriodService,
    private readonly referrals: ReferralService,
    private readonly lava: LavaClient,
    private readonly incidents: IntegrationIncidentService,
  ) {}

  async reconcileUnknownPaymentIntents(limit = 20): Promise<number> {
    const rows = await this.database.db
      .select()
      .from(billingPaymentIntents)
      .where(
        and(
          eq(billingPaymentIntents.provider, 'lava'),
          eq(billingPaymentIntents.status, 'unknown'),
        ),
      )
      .orderBy(asc(billingPaymentIntents.createdAt))
      .limit(limit);
    let resolved = 0;
    for (const row of rows) {
      try {
        let providerIntent: LavaPaymentIntent | null;
        if (row.providerPaymentIntentId !== null) {
          const read = await this.lava.getPaymentIntent(
            row.providerPaymentIntentId,
          );
          if (read.status !== 'success') {
            await this.paymentIntentIncident(
              row.id,
              row.accountId,
              'payment_intent_read_failed',
              { readStatus: read.status },
            );
            continue;
          }
          providerIntent = read.data;
        } else {
          providerIntent = await this.searchUnknownPaymentIntent(row);
        }
        if (!providerIntent) {
          continue;
        }
        if (await this.applyProviderPaymentIntent(row, providerIntent)) {
          resolved += 1;
        }
      } catch (error) {
        if (!(error instanceof HttpException)) {
          throw error;
        }
        await this.paymentIntentIncident(row.id, row.accountId, error.message);
      }
    }
    return resolved;
  }

  async reconcileUnknownRenewals(limit = 20): Promise<number> {
    const rows = await this.database.db
      .select()
      .from(billingRenewals)
      .where(
        and(
          eq(billingRenewals.provider, 'lava'),
          eq(billingRenewals.status, 'unknown'),
        ),
      )
      .orderBy(asc(billingRenewals.createdAt))
      .limit(limit);
    let resolved = 0;
    for (const row of rows) {
      try {
        const read = await this.lava.getRenewal(row.providerRenewalId);
        if (read.status !== 'success') {
          await this.renewalIncident(
            row.id,
            'renewal_read_failed',
            { providerRenewalId: row.providerRenewalId, readStatus: read.status },
            row.accountId,
          );
          continue;
        }
        const provider = read.data;
        if (provider.status === 'NEW' || provider.status === 'PENDING' ||
          provider.status === 'RETRYING') {
          continue;
        }
        const subscription =
          (row.subscriptionId
            ? await this.billing.findSubscriptionById(row.subscriptionId)
            : undefined) ??
          (provider.subscriptionId
            ? await this.billing.findSubscriptionByProviderSubscriptionId(
                'lava',
                provider.subscriptionId,
              )
            : undefined);
        if (!subscription) {
          await this.renewalIncident(
            row.id,
            'renewal_subscription_not_found',
            { providerRenewalId: row.providerRenewalId },
            row.accountId,
          );
          continue;
        }
        const amount = providerAmountMinor(provider);
        const currency = providerCurrency(provider);
        if (
          amount === null ||
          currency === null ||
          amount !== row.amountMinor ||
          currency !== row.currency
        ) {
          await this.renewalIncident(
            row.id,
            'renewal_amount_mismatch',
            {
              providerRenewalId: row.providerRenewalId,
              expectedAmountMinor: row.amountMinor,
              expectedCurrency: row.currency,
              providerAmountMinor: amount,
              providerCurrency: currency,
            },
            subscription.accountId,
          );
          continue;
        }
        const occurredAt =
          date(provider.processedAt) ??
          date(provider.createdAt) ??
          row.occurredAt;
        await this.periods.applyRecurringRenewal({
          accountId: subscription.accountId,
          provider: 'lava',
          subscriptionId: subscription.id,
          providerRenewalId: row.providerRenewalId,
          status:
            provider.status === 'COMPLETED' ? 'succeeded' : 'failed',
          amountMinor: amount,
          currency,
          attempts: provider.attempts?.count ?? row.attempts,
          occurredAt,
        });
        resolved += 1;
        await this.resolveIncident(
          `lava:reconcile:renewal:${row.id}`,
          'provider_renewal_reconciled',
        );
      } catch (error) {
        if (!(error instanceof HttpException)) {
          throw error;
        }
        await this.renewalIncident(
          row.id,
          'renewal_apply_conflict',
          { providerRenewalId: row.providerRenewalId, message: error.message },
          row.accountId,
        );
      }
    }
    return resolved;
  }

  async reconcileUnknownSubscriptions(limit = 20): Promise<number> {
    const rows = await this.database.db
      .select()
      .from(billingSubscriptions)
      .where(
        and(
          eq(billingSubscriptions.provider, 'lava'),
          eq(billingSubscriptions.status, 'unknown'),
        ),
      )
      .orderBy(asc(billingSubscriptions.createdAt))
      .limit(limit);
    let resolved = 0;
    for (const row of rows) {
      try {
        const read = await this.lava.getSubscription(
          row.providerSubscriptionId,
        );
        if (read.status !== 'success') {
          await this.subscriptionIncident(
            row,
            'subscription_read_failed',
            { readStatus: read.status },
          );
          continue;
        }
        if (read.data.status === 'UNKNOWN') {
          continue;
        }
        await this.syncSubscription(row, read.data);
        resolved += 1;
        await this.resolveIncident(
          `lava:reconcile:subscription:${row.id}`,
          'provider_subscription_reconciled',
        );
      } catch (error) {
        if (!(error instanceof HttpException)) {
          throw error;
        }
        await this.subscriptionIncident(
          row,
          'subscription_apply_conflict',
          { message: error.message },
        );
      }
    }
    return resolved;
  }

  async reconcileCancellationIncidents(limit = 20): Promise<number> {
    const open = await this.incidents.listOpen('subscription_cancel', limit);
    let resolved = 0;
    for (const incident of open) {
      if (!incident.providerSubscriptionId) {
        continue;
      }
      const read = await this.lava.getSubscription(
        incident.providerSubscriptionId,
      );
      if (read.status !== 'success') {
        continue;
      }
      const local = await this.billing.findSubscriptionByProviderSubscriptionId(
        'lava',
        incident.providerSubscriptionId,
      );
      if (read.data.status === 'ACTIVE' && !date(read.data.cancelledAt)) {
        const retry = await this.lava.cancelSubscription(
          incident.providerSubscriptionId,
        );
        if (retry.status !== 'success') {
          continue;
        }
      } else if (local) {
        await this.syncSubscription(local, read.data);
      }
      if (
        read.data.status === 'CANCELLED' ||
        read.data.status === 'FAILED' ||
        date(read.data.cancelledAt) !== null
      ) {
        await this.incidents.resolve(
          incident.id,
          'lava_subscription_confirmation_read',
        );
        resolved += 1;
      }
    }
    return resolved;
  }

  async reconcileDeletedAccountSubscriptions(limit = 20): Promise<number> {
    const subscriptions =
      await this.billing.findActiveSubscriptionsForDeletedAccounts(limit);
    let reconciled = 0;
    for (const local of subscriptions) {
      const read = await this.lava.getSubscription(
        local.providerSubscriptionId,
      );
      if (read.status !== 'success') {
        await this.subscriptionIncident(
          local,
          'deleted_account_subscription_read_failed',
          { readStatus: read.status },
        );
        continue;
      }
      if (read.data.status === 'ACTIVE' && !date(read.data.cancelledAt)) {
        const retry = await this.lava.cancelSubscription(
          local.providerSubscriptionId,
        );
        if (retry.status !== 'success') {
          await this.subscriptionIncident(
            local,
            'deleted_account_cancel_retry_failed',
            { retryStatus: retry.status },
          );
        }
        continue;
      }
      await this.syncSubscription(local, read.data);
      reconciled += 1;
    }
    return reconciled;
  }

  async recalculateExpiredQualifications(limit = 100): Promise<number> {
    const rows = await this.database.db
      .select({ accountId: accountQualification.accountId })
      .from(accountQualification)
      .where(
        and(
          eq(accountQualification.paidActive, true),
          sql`not exists (
            select 1 from billing_paid_periods p
            where p.account_id = ${accountQualification.accountId}
              and p.status = 'active'
              and p.start_at <= now()
              and p.end_at > now()
          )`,
        ),
      )
      .limit(limit);
    for (const row of rows) {
      await this.referrals.recalculateForFundingChange(row.accountId);
    }
    return rows.length;
  }

  private async searchUnknownPaymentIntent(
    row: typeof billingPaymentIntents.$inferSelect,
  ): Promise<LavaPaymentIntent | null> {
    const [account] = await this.database.db
      .select({
        billingEmail: users.billingEmail,
        verifiedLoginEmail: users.verifiedLoginEmail,
      })
      .from(users)
      .where(eq(users.id, row.accountId));
    const email = account?.billingEmail ?? account?.verifiedLoginEmail;
    if (!email) {
      await this.paymentIntentIncident(
        row.id,
        row.accountId,
        'account_has_no_email_for_search',
      );
      return null;
    }
    const search = await this.lava.searchPaymentIntents(email);
    if (search.status !== 'success') {
      await this.paymentIntentIncident(
        row.id,
        row.accountId,
        'payment_intent_search_failed',
        { searchStatus: search.status },
      );
      return null;
    }
    const expected = new Date(row.createdAt.getTime() - 5 * 60_000);
    const candidates: LavaPaymentIntent[] = [];
    for (const candidate of search.data.data) {
      if (
        candidate.buyerEmail?.toLowerCase() !== email.toLowerCase() ||
        candidate.id === row.providerPaymentIntentId
      ) {
        continue;
      }
      const candidateMinor = providerAmountMinor(candidate);
      const candidateCurrency = providerCurrency(candidate);
      const providerCreatedAt = date(candidate.createdAt);
      if (
        candidateMinor !== row.amountMinor ||
        candidateCurrency !== row.currency ||
        mapPaymentType(candidate.type) !== row.type ||
        (row.offerId !== null && candidate.productOfferId !== row.offerId) ||
        (providerCreatedAt !== null && providerCreatedAt < expected)
      ) {
        continue;
      }
      const linked = await this.billing.findPaymentIntentByProviderPaymentIntentId(
        'lava',
        candidate.id,
      );
      if (linked && linked.id !== row.id) {
        continue;
      }
      candidates.push(candidate);
    }
    if (candidates.length !== 1) {
      await this.paymentIntentIncident(
        row.id,
        row.accountId,
        candidates.length === 0
          ? 'payment_intent_not_found_in_provider'
          : 'payment_intent_search_ambiguous',
        { candidateCount: candidates.length },
      );
      return null;
    }
    return candidates[0]!;
  }

  private async applyProviderPaymentIntent(
    row: typeof billingPaymentIntents.$inferSelect,
    provider: LavaPaymentIntent,
  ): Promise<boolean> {
    if (mapPaymentType(provider.type) !== row.type) {
      await this.paymentIntentIncident(
        row.id,
        row.accountId,
        'provider_payment_intent_type_mismatch',
        { providerType: provider.type, internalType: row.type },
      );
      return false;
    }
    if (provider.status === 'UNKNOWN') {
      await this.paymentIntentIncident(
        row.id,
        row.accountId,
        'provider_payment_intent_unknown',
      );
      return false;
    }
    const amount = providerAmountMinor(provider);
    const currency = providerCurrency(provider);
    if (
      amount === null ||
      currency === null ||
      amount !== row.amountMinor ||
      currency !== row.currency
    ) {
      await this.paymentIntentIncident(
        row.id,
        row.accountId,
        'provider_payment_intent_amount_mismatch',
        {
          expectedAmountMinor: row.amountMinor,
          expectedCurrency: row.currency,
          providerAmountMinor: amount,
          providerCurrency: currency,
        },
      );
      return false;
    }
    const mapped = mapPaymentStatus(provider.status);
    if (provider.status === 'COMPLETED') {
      const paidAt = date(provider.processedAt) ?? date(provider.createdAt);
      if (!paidAt) {
        await this.paymentIntentIncident(
          row.id,
          row.accountId,
          'provider_payment_intent_time_missing',
        );
        return false;
      }
      let subscriptionId: string | null = null;
      let subscriptionSnapshot:
        | {
            providerSubscriptionId: string;
            status: 'active' | 'cancelled' | 'failed' | 'unknown';
            accessEndsAt: Date | null;
            nextChargeAt: Date | null;
            cancelledAt: Date | null;
          }
        | undefined;
      if (provider.subscriptionId) {
        const existing =
          await this.billing.findSubscriptionByProviderSubscriptionId(
            'lava',
            provider.subscriptionId,
          );
        if (existing) {
          subscriptionId = existing.id;
        } else {
          const read = await this.lava.getSubscription(
            provider.subscriptionId,
          );
          const remote = read.status === 'success' ? read.data : null;
          subscriptionSnapshot = {
            providerSubscriptionId: provider.subscriptionId,
            status: remote ? mapSubscriptionStatus(remote) ?? 'unknown' : 'unknown',
            accessEndsAt: remote ? date(remote.accessEndsAt) : null,
            nextChargeAt: remote ? date(remote.nextChargeAt) : null,
            cancelledAt: remote ? date(remote.cancelledAt) : null,
          };
        }
      } else if (row.type === 'subscription') {
        await this.paymentIntentIncident(
          row.id,
          row.accountId,
          'provider_payment_intent_subscription_missing',
        );
        return false;
      }
      await this.billing.updatePaymentIntent(row.id, {
        ...(row.providerPaymentIntentId === null
          ? { providerPaymentIntentId: provider.id }
          : {}),
      });
      await this.periods.confirmManualPayment({
        accountId: row.accountId,
        provider: row.provider,
        paymentIntentId: row.id,
        amountMinor: row.amountMinor,
        currency: row.currency,
        paidAt,
        ...(subscriptionId ? { subscriptionId } : {}),
        ...(subscriptionSnapshot
          ? {
              subscription: {
                ...subscriptionSnapshot,
                offerId: row.offerId,
              },
            }
          : {}),
      });
      await this.resolveIncident(
        `lava:reconcile:payment-intent:${row.id}`,
        'provider_payment_intent_completed',
      );
      return true;
    }
    if (mapped) {
      await this.billing.updatePaymentIntent(row.id, {
        ...(row.providerPaymentIntentId === null
          ? { providerPaymentIntentId: provider.id }
          : {}),
        status: mapped,
      });
      await this.resolveIncident(
        `lava:reconcile:payment-intent:${row.id}`,
        `provider_payment_intent_${mapped}`,
      );
      return true;
    }
    return false;
  }

  private async syncSubscription(
    local: typeof billingSubscriptions.$inferSelect,
    remote: LavaSubscription,
  ): Promise<void> {
    const mapped = mapSubscriptionStatus(remote);
    if (!mapped) {
      return;
    }
    const status =
      mapped === 'cancelled' &&
      remote.accessEndsAt &&
      date(remote.accessEndsAt)!.getTime() <= Date.now()
        ? 'expired'
        : mapped;
    await this.billing.upsertSubscription({
      accountId: local.accountId,
      provider: local.provider,
      providerSubscriptionId: local.providerSubscriptionId,
      offerId: local.offerId,
      firstPaymentIntentId: local.firstPaymentIntentId,
      status,
      ...(date(remote.accessEndsAt)
        ? { accessEndsAt: date(remote.accessEndsAt) }
        : {}),
      ...(date(remote.cancelledAt)
        ? { cancelledAt: date(remote.cancelledAt) }
        : {}),
      ...(date(remote.nextChargeAt)
        ? { nextChargeAt: date(remote.nextChargeAt) }
        : { nextChargeAt: null }),
    });
  }

  private async paymentIntentIncident(
    paymentIntentId: string,
    accountId: string,
    reason: string,
    details: unknown = null,
  ): Promise<void> {
    await this.incidents.record({
      provider: 'lava',
      type: 'payment_intent_reconciliation',
      dedupeKey: `lava:reconcile:payment-intent:${paymentIntentId}`,
      accountId,
      reason,
      details,
    });
  }

  private async renewalIncident(
    renewalId: string,
    reason: string,
    details: unknown,
    accountId: string | null,
  ): Promise<void> {
    await this.incidents.record({
      provider: 'lava',
      type: 'renewal_reconciliation',
      dedupeKey: `lava:reconcile:renewal:${renewalId}`,
      accountId,
      reason,
      details,
    });
  }

  private async subscriptionIncident(
    subscription: typeof billingSubscriptions.$inferSelect,
    reason: string,
    details: unknown,
  ): Promise<void> {
    await this.incidents.record({
      provider: 'lava',
      type: 'subscription_reconciliation',
      dedupeKey: `lava:reconcile:subscription:${subscription.id}`,
      accountId: subscription.accountId,
      subscriptionId: subscription.id,
      providerSubscriptionId: subscription.providerSubscriptionId,
      reason,
      details,
    });
  }

  private async resolveIncident(
    dedupeKey: string,
    note: string,
  ): Promise<void> {
    const incident = await this.incidents.findByDedupeKey(dedupeKey);
    if (incident && incident.status === 'open') {
      await this.incidents.resolve(incident.id, note);
    }
  }
}

