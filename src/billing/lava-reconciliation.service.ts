import { HttpException, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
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
  reconciliationTasks,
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

const TASK_BACKOFF_BASE_MS = 60_000;
const TASK_BACKOFF_MAX_MS = 60 * 60_000;
const TASK_MAX_ATTEMPTS = 8;

class ReconciliationRetryError extends Error {}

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
    const now = new Date();
    const rows = (
      await this.database.db
        .select({ row: billingPaymentIntents })
        .from(billingPaymentIntents)
        .leftJoin(
          reconciliationTasks,
          and(
            eq(reconciliationTasks.taskType, 'payment_intent'),
            eq(reconciliationTasks.entityId, billingPaymentIntents.id),
          ),
        )
        .where(
          and(
            eq(billingPaymentIntents.provider, 'lava'),
            eq(billingPaymentIntents.status, 'unknown'),
            or(
              isNull(reconciliationTasks.id),
              and(
                eq(reconciliationTasks.blocked, false),
                or(
                  isNull(reconciliationTasks.nextAttemptAt),
                  lte(reconciliationTasks.nextAttemptAt, now),
                ),
              ),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${reconciliationTasks.nextAttemptAt}, ${billingPaymentIntents.createdAt})`,
          asc(billingPaymentIntents.createdAt),
        )
        .limit(limit)
    ).map((item) => item.row);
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
            await this.failTask(
              'payment_intent',
              row.id,
              `payment_intent_read_failed:${read.status}`,
            );
            continue;
          }
          providerIntent = read.data;
        } else {
          providerIntent = await this.searchUnknownPaymentIntent(row);
        }
        if (!providerIntent) {
          await this.failTask(
            'payment_intent',
            row.id,
            'provider_payment_intent_unresolved',
          );
          continue;
        }
        if (await this.applyProviderPaymentIntent(row, providerIntent)) {
          await this.clearTask('payment_intent', row.id);
          resolved += 1;
        } else {
          await this.failTask(
            'payment_intent',
            row.id,
            'provider_payment_intent_not_applied',
          );
        }
      } catch (error) {
        if (!(error instanceof HttpException)) {
          throw error;
        }
        await this.paymentIntentIncident(row.id, row.accountId, error.message);
        await this.failTask('payment_intent', row.id, error.message);
      }
    }
    return resolved;
  }

  async reconcileUnknownRenewals(limit = 20): Promise<number> {
    const now = new Date();
    const rows = (
      await this.database.db
        .select({ row: billingRenewals })
        .from(billingRenewals)
        .leftJoin(
          reconciliationTasks,
          and(
            eq(reconciliationTasks.taskType, 'renewal'),
            eq(reconciliationTasks.entityId, billingRenewals.id),
          ),
        )
        .where(
          and(
            eq(billingRenewals.provider, 'lava'),
            eq(billingRenewals.status, 'unknown'),
            or(
              isNull(reconciliationTasks.id),
              and(
                eq(reconciliationTasks.blocked, false),
                or(
                  isNull(reconciliationTasks.nextAttemptAt),
                  lte(reconciliationTasks.nextAttemptAt, now),
                ),
              ),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${reconciliationTasks.nextAttemptAt}, ${billingRenewals.createdAt})`,
          asc(billingRenewals.createdAt),
        )
        .limit(limit)
    ).map((item) => item.row);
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
          await this.failTask(
            'renewal',
            row.id,
            `renewal_read_failed:${read.status}`,
          );
          continue;
        }
        const provider = read.data;
        if (
          provider.status === 'NEW' ||
          provider.status === 'PENDING' ||
          provider.status === 'RETRYING' ||
          provider.status === 'UNKNOWN'
        ) {
          const task = await this.failTask(
            'renewal',
            row.id,
            `provider_renewal_pending:${provider.status}`,
          );
          if (task.blocked) {
            await this.renewalIncident(
              row.id,
              'renewal_reconciliation_timeout',
              { providerRenewalId: row.providerRenewalId },
              row.accountId,
            );
          }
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
          await this.failTask(
            'renewal',
            row.id,
            'renewal_subscription_not_found',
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
          await this.failTask('renewal', row.id, 'renewal_amount_mismatch');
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
        await this.clearTask('renewal', row.id);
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
        await this.failTask('renewal', row.id, error.message);
      }
    }
    return resolved;
  }

  async reconcileUnknownSubscriptions(limit = 20): Promise<number> {
    const now = new Date();
    const rows = (
      await this.database.db
        .select({ row: billingSubscriptions })
        .from(billingSubscriptions)
        .leftJoin(
          reconciliationTasks,
          and(
            eq(reconciliationTasks.taskType, 'subscription'),
            eq(reconciliationTasks.entityId, billingSubscriptions.id),
          ),
        )
        .where(
          and(
            eq(billingSubscriptions.provider, 'lava'),
            eq(billingSubscriptions.status, 'unknown'),
            or(
              isNull(reconciliationTasks.id),
              and(
                eq(reconciliationTasks.blocked, false),
                or(
                  isNull(reconciliationTasks.nextAttemptAt),
                  lte(reconciliationTasks.nextAttemptAt, now),
                ),
              ),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${reconciliationTasks.nextAttemptAt}, ${billingSubscriptions.createdAt})`,
          asc(billingSubscriptions.createdAt),
        )
        .limit(limit)
    ).map((item) => item.row);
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
          await this.failTask(
            'subscription',
            row.id,
            `subscription_read_failed:${read.status}`,
          );
          continue;
        }
        if (read.data.status === 'UNKNOWN') {
          const task = await this.failTask(
            'subscription',
            row.id,
            'provider_subscription_unknown',
          );
          if (task.blocked) {
            await this.subscriptionIncident(
              row,
              'subscription_reconciliation_timeout',
              null,
            );
          }
          continue;
        }
        await this.syncSubscription(row, read.data);
        resolved += 1;
        await this.clearTask('subscription', row.id);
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
        await this.failTask('subscription', row.id, error.message);
      }
    }
    return resolved;
  }

  async reconcilePendingPaymentIntents(limit = 20): Promise<number> {
    const now = new Date();
    const rows = (
      await this.database.db
        .select({ row: billingPaymentIntents })
        .from(billingPaymentIntents)
        .leftJoin(
          reconciliationTasks,
          and(
            eq(reconciliationTasks.taskType, 'payment_intent_pending'),
            eq(reconciliationTasks.entityId, billingPaymentIntents.id),
          ),
        )
        .where(
          and(
            eq(billingPaymentIntents.provider, 'lava'),
            eq(billingPaymentIntents.status, 'pending'),
            or(
              isNull(reconciliationTasks.id),
              and(
                eq(reconciliationTasks.blocked, false),
                or(
                  isNull(reconciliationTasks.nextAttemptAt),
                  lte(reconciliationTasks.nextAttemptAt, now),
                ),
              ),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${reconciliationTasks.nextAttemptAt}, ${billingPaymentIntents.createdAt})`,
          asc(billingPaymentIntents.createdAt),
        )
        .limit(limit)
    ).map((item) => item.row);
    let resolved = 0;
    for (const row of rows) {
      if (!row.providerPaymentIntentId) {
        await this.paymentIntentIncident(
          row.id,
          row.accountId,
          'pending_payment_intent_missing_provider_id',
        );
        await this.failTask(
          'payment_intent_pending',
          row.id,
          'pending_payment_intent_missing_provider_id',
        );
        continue;
      }
      try {
        const read = await this.lava.getPaymentIntent(
          row.providerPaymentIntentId,
        );
        if (read.status !== 'success') {
          await this.paymentIntentIncident(
            row.id,
            row.accountId,
            'pending_payment_intent_read_failed',
            { readStatus: read.status, kind: read.error.kind },
          );
          await this.failTask(
            'payment_intent_pending',
            row.id,
            `pending_payment_intent_read_failed:${read.status}`,
          );
          continue;
        }
        if (
          read.data.status === 'COMPLETED' ||
          read.data.status === 'FAILED' ||
          read.data.status === 'CANCELLED'
        ) {
          if (await this.applyProviderPaymentIntent(row, read.data)) {
            await this.clearTask('payment_intent_pending', row.id);
            resolved += 1;
          } else {
            await this.failTask(
              'payment_intent_pending',
              row.id,
              'pending_payment_intent_not_applied',
            );
          }
          continue;
        }
        if (read.data.status === 'UNKNOWN') {
          await this.paymentIntentIncident(
            row.id,
            row.accountId,
            'provider_payment_intent_unknown',
          );
        }
        const task = await this.failTask(
          'payment_intent_pending',
          row.id,
          `provider_payment_intent_${read.data.status.toLowerCase()}`,
        );
        if (task.blocked) {
          await this.paymentIntentIncident(
            row.id,
            row.accountId,
            'pending_payment_intent_reconciliation_timeout',
          );
        }
      } catch (error) {
        if (!(error instanceof HttpException)) {
          throw error;
        }
        await this.paymentIntentIncident(row.id, row.accountId, error.message);
        await this.failTask('payment_intent_pending', row.id, error.message);
      }
    }
    return resolved;
  }

  async reconcileMissedRenewals(limit = 20): Promise<number> {
    const now = new Date();
    const rows = (
      await this.database.db
        .select({ subscription: billingSubscriptions })
        .from(billingSubscriptions)
        .innerJoin(users, eq(users.id, billingSubscriptions.accountId))
        .leftJoin(
          reconciliationTasks,
          and(
            eq(reconciliationTasks.taskType, 'missed_renewal'),
            eq(reconciliationTasks.entityId, billingSubscriptions.id),
          ),
        )
        .where(
          and(
            eq(billingSubscriptions.provider, 'lava'),
            eq(billingSubscriptions.status, 'active'),
            isNull(billingSubscriptions.cancelledAt),
            eq(users.status, 'active'),
            or(
              isNull(billingSubscriptions.nextChargeAt),
              lte(billingSubscriptions.nextChargeAt, now),
            ),
            sql`not exists (
              select 1 from billing_paid_periods p
              where p.subscription_id = ${billingSubscriptions.id}
                and p.status = 'active'
                and p.end_at > now()
            )`,
            or(
              isNull(reconciliationTasks.id),
              and(
                eq(reconciliationTasks.blocked, false),
                or(
                  isNull(reconciliationTasks.nextAttemptAt),
                  lte(reconciliationTasks.nextAttemptAt, now),
                ),
              ),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${reconciliationTasks.nextAttemptAt}, ${billingSubscriptions.nextChargeAt}, ${billingSubscriptions.createdAt})`,
          asc(billingSubscriptions.createdAt),
        )
        .limit(limit)
    ).map((item) => item.subscription);
    let resolved = 0;
    for (const subscription of rows) {
      try {
        const renewals: Array<{
          id: string;
          status: string;
          amount: { currency: string | null; total: number | null } | null;
          attempts?: { count: number | null } | null;
          createdAt: string | null;
          processedAt: string | null;
        }> = [];
        let startingAfter: string | undefined;
        let truncated = false;
        for (let page = 0; page < 10; page += 1) {
          const read = await this.lava.listRenewals({
            subscriptionId: subscription.providerSubscriptionId,
            limit: 100,
            ...(startingAfter ? { startingAfter } : {}),
          });
          if (read.status !== 'success') {
            throw new ReconciliationRetryError(
              `missed_renewal_list_${read.status}`,
            );
          }
          renewals.push(...read.data.data);
          if (!read.data.hasMore) {
            break;
          }
          startingAfter = read.data.data.at(-1)?.id;
          if (!startingAfter) {
            throw new ReconciliationRetryError('missed_renewal_cursor_missing');
          }
          if (page === 9) {
            truncated = true;
          }
        }
        if (truncated) {
          await this.subscriptionIncident(
            subscription,
            'missed_renewal_list_truncated',
            null,
          );
          await this.failTask(
            'missed_renewal',
            subscription.id,
            'missed_renewal_list_truncated',
          );
          continue;
        }
        let applied = 0;
        let hasUnknown = false;
        let hasNonterminal = false;
        renewals.sort((left, right) => {
          const leftAt =
            date(left.processedAt)?.getTime() ??
            date(left.createdAt)?.getTime() ??
            0;
          const rightAt =
            date(right.processedAt)?.getTime() ??
            date(right.createdAt)?.getTime() ??
            0;
          return leftAt - rightAt;
        });
        for (const renewal of renewals) {
          if (renewal.status === 'UNKNOWN') {
            hasUnknown = true;
            continue;
          }
          if (
            renewal.status !== 'COMPLETED' &&
            renewal.status !== 'FAILED' &&
            renewal.status !== 'CANCELLED'
          ) {
            hasNonterminal = true;
            continue;
          }
          const existing = await this.billing.findRenewalByProviderRenewalId(
            'lava',
            renewal.id,
          );
          if (existing && existing.status === 'succeeded') {
            continue;
          }
          if (
            existing &&
            existing.status === 'failed' &&
            renewal.status !== 'COMPLETED'
          ) {
            continue;
          }
          const amount = renewal.amount
            ? providerAmountMinor(renewal)
            : null;
          const currency = renewal.amount
            ? providerCurrency(renewal)
            : null;
          const occurredAt =
            date(renewal.processedAt) ?? date(renewal.createdAt);
          if (!amount || !currency || !occurredAt) {
            await this.subscriptionIncident(
              subscription,
              'missed_renewal_field_missing',
              { providerRenewalId: renewal.id },
            );
            continue;
          }
          await this.periods.applyRecurringRenewal({
            accountId: subscription.accountId,
            provider: 'lava',
            subscriptionId: subscription.id,
            providerRenewalId: renewal.id,
            status:
              renewal.status === 'COMPLETED' ? 'succeeded' : 'failed',
            amountMinor: amount,
            currency,
            attempts: renewal.attempts?.count ?? 1,
            occurredAt,
          });
          applied += 1;
        }
        if (hasUnknown) {
          await this.subscriptionIncident(
            subscription,
            'missed_renewal_unknown',
            { providerSubscriptionId: subscription.providerSubscriptionId },
          );
          const task = await this.failTask(
            'missed_renewal',
            subscription.id,
            'missed_renewal_unknown',
          );
          if (task.blocked) {
            await this.subscriptionIncident(
              subscription,
              'missed_renewal_reconciliation_timeout',
              null,
            );
          }
          continue;
        }
        if (hasNonterminal) {
          const task = await this.failTask(
            'missed_renewal',
            subscription.id,
            'missed_renewal_nonterminal',
          );
          if (task.blocked) {
            await this.subscriptionIncident(
              subscription,
              'missed_renewal_reconciliation_timeout',
              null,
            );
          }
          continue;
        }
        const readSubscription = await this.lava.getSubscription(
          subscription.providerSubscriptionId,
        );
        if (readSubscription.status !== 'success') {
          throw new ReconciliationRetryError(
            `missed_renewal_subscription_read_${readSubscription.status}`,
          );
        }
        await this.syncSubscription(subscription, readSubscription.data);
        if (
          readSubscription.data.status === 'ACTIVE' &&
          date(readSubscription.data.cancelledAt) === null
        ) {
          if (readSubscription.data.nextChargeAt === null) {
            const task = await this.failTask(
              'missed_renewal',
              subscription.id,
              'missed_renewal_waiting_for_provider',
            );
            if (task.blocked) {
              await this.subscriptionIncident(
                subscription,
                'missed_renewal_reconciliation_timeout',
                null,
              );
            }
            continue;
          }
          const nextCharge = date(readSubscription.data.nextChargeAt);
          if (nextCharge && nextCharge.getTime() <= Date.now()) {
            const task = await this.failTask(
              'missed_renewal',
              subscription.id,
              'missed_renewal_next_charge_due',
            );
            if (task.blocked) {
              await this.subscriptionIncident(
                subscription,
                'missed_renewal_reconciliation_timeout',
                null,
              );
            }
            continue;
          }
        }
        await this.clearTask('missed_renewal', subscription.id);
        await this.resolveIncident(
          `lava:reconcile:subscription:${subscription.id}`,
          'missed_renewal_reconciled',
        );
        if (applied > 0) {
          resolved += 1;
        }
      } catch (error) {
        if (
          !(error instanceof HttpException) &&
          !(error instanceof ReconciliationRetryError)
        ) {
          throw error;
        }
        await this.subscriptionIncident(
          subscription,
          'missed_renewal_read_or_apply_failed',
          { message: error.message },
        );
        const task = await this.failTask(
          'missed_renewal',
          subscription.id,
          error.message,
        );
        if (task.blocked) {
          await this.subscriptionIncident(
            subscription,
            'missed_renewal_reconciliation_timeout',
            null,
          );
        }
      }
    }
    return resolved;
  }

  async reconcileCancellationIncidents(limit = 20): Promise<number> {
    const open = await this.incidents.listOpenDue(
      'subscription_cancel',
      'cancellation',
      limit,
    );
    let resolved = 0;
    for (const incident of open) {
      if (!incident.providerSubscriptionId) {
        continue;
      }
      const read = await this.lava.getSubscription(
        incident.providerSubscriptionId,
      );
      if (read.status !== 'success') {
        await this.recordCancellationIncident(
          incident,
          'cancellation_read_failed',
          { readStatus: read.status, kind: read.error.kind },
        );
        await this.failTask(
          'cancellation',
          incident.id,
          `cancellation_read_failed:${read.status}`,
        );
        continue;
      }
      const local = await this.billing.findSubscriptionByProviderSubscriptionId(
        'lava',
        incident.providerSubscriptionId,
      );
      if (read.data.status === 'UNKNOWN') {
        const task = await this.failTask(
          'cancellation',
          incident.id,
          'provider_subscription_unknown',
        );
        if (task.blocked) {
          await this.recordCancellationIncident(
            incident,
            'cancellation_reconciliation_timeout',
            null,
          );
        }
        continue;
      }
      if (read.data.status === 'ACTIVE' && !date(read.data.cancelledAt)) {
        const retry = await this.lava.cancelSubscription(
          incident.providerSubscriptionId,
        );
        if (retry.status !== 'success') {
          await this.recordCancellationIncident(
            incident,
            retry.status === 'unknown'
              ? `cancel_retry_unknown:${retry.error.kind}`
              : `cancel_retry_rejected:${retry.error.kind}`,
            {
              kind: retry.error.kind,
              code: retry.error.code,
              httpStatus: retry.error.httpStatus,
              retryAfterSeconds: retry.error.retryAfterSeconds,
            },
          );
          const task = await this.failTask(
            'cancellation',
            incident.id,
            `cancel_retry_${retry.status}`,
          );
          if (task.blocked) {
            await this.recordCancellationIncident(
              incident,
              'cancellation_retry_exhausted',
              null,
            );
          }
          continue;
        }
        const task = await this.failTask(
          'cancellation',
          incident.id,
          'cancellation_confirmation_pending',
        );
        if (task.blocked) {
          await this.recordCancellationIncident(
            incident,
            'cancellation_reconciliation_timeout',
            null,
          );
        }
        continue;
      }
      if (local) {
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
        await this.clearTask('cancellation', incident.id);
        resolved += 1;
      }
    }
    return resolved;
  }

  async reconcileDeletedAccountSubscriptions(limit = 20): Promise<number> {
    const now = new Date();
    const subscriptions = (
      await this.database.db
        .select({ subscription: billingSubscriptions })
        .from(billingSubscriptions)
        .innerJoin(users, eq(users.id, billingSubscriptions.accountId))
        .leftJoin(
          reconciliationTasks,
          and(
            eq(reconciliationTasks.taskType, 'deleted_subscription'),
            eq(reconciliationTasks.entityId, billingSubscriptions.id),
          ),
        )
        .where(
          and(
            eq(billingSubscriptions.provider, 'lava'),
            eq(billingSubscriptions.status, 'active'),
            isNull(billingSubscriptions.cancelledAt),
            eq(users.status, 'deleted'),
            or(
              isNull(reconciliationTasks.id),
              and(
                eq(reconciliationTasks.blocked, false),
                or(
                  isNull(reconciliationTasks.nextAttemptAt),
                  lte(reconciliationTasks.nextAttemptAt, now),
                ),
              ),
            ),
          ),
        )
        .orderBy(
          sql`coalesce(${reconciliationTasks.nextAttemptAt}, ${billingSubscriptions.createdAt})`,
          asc(billingSubscriptions.createdAt),
        )
        .limit(limit)
    ).map((item) => item.subscription);
    let reconciled = 0;
    for (const local of subscriptions) {
      const read = await this.lava.getSubscription(
        local.providerSubscriptionId,
      );
      if (read.status !== 'success') {
        await this.subscriptionIncident(
          local,
          'deleted_account_subscription_read_failed',
          { readStatus: read.status, kind: read.error.kind },
        );
        await this.failTask(
          'deleted_subscription',
          local.id,
          `deleted_account_subscription_read_failed:${read.status}`,
        );
        continue;
      }
      if (read.data.status === 'UNKNOWN') {
        const task = await this.failTask(
          'deleted_subscription',
          local.id,
          'provider_subscription_unknown',
        );
        if (task.blocked) {
          await this.subscriptionIncident(
            local,
            'deleted_account_subscription_timeout',
            null,
          );
        }
        continue;
      }
      if (read.data.status === 'ACTIVE' && !date(read.data.cancelledAt)) {
        const retry = await this.lava.cancelSubscription(
          local.providerSubscriptionId,
        );
        if (retry.status !== 'success') {
          await this.subscriptionIncident(
            local,
            `deleted_account_cancel_retry_${retry.status}`,
            {
              kind: retry.error.kind,
              code: retry.error.code,
              httpStatus: retry.error.httpStatus,
              retryAfterSeconds: retry.error.retryAfterSeconds,
            },
          );
          const task = await this.failTask(
            'deleted_subscription',
            local.id,
            `deleted_account_cancel_retry_${retry.status}`,
          );
          if (task.blocked) {
            await this.subscriptionIncident(
              local,
              'deleted_account_cancel_retry_exhausted',
              null,
            );
          }
          continue;
        }
        const task = await this.failTask(
          'deleted_subscription',
          local.id,
          'deleted_cancellation_confirmation_pending',
        );
        if (task.blocked) {
          await this.subscriptionIncident(
            local,
            'deleted_account_cancellation_confirmation_timeout',
            null,
          );
        }
        continue;
      }
      await this.syncSubscription(local, read.data);
      await this.clearTask('deleted_subscription', local.id);
      await this.resolveIncident(
        `lava:reconcile:subscription:${local.id}`,
        'deleted_account_subscription_confirmed',
      );
      await this.resolveIncident(
        `lava:subscription-cancel:${local.providerSubscriptionId}`,
        'deleted_account_subscription_confirmed',
      );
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
      .select({ billingEmail: users.billingEmail })
      .from(users)
      .where(eq(users.id, row.accountId));
    const email = account?.billingEmail;
    if (!email) {
      await this.paymentIntentIncident(
        row.id,
        row.accountId,
        'account_has_no_billing_email_for_search',
      );
      return null;
    }
    const expected = new Date(row.createdAt.getTime() - 5 * 60_000);
    const latest = new Date(row.createdAt.getTime() + 7 * 24 * 60 * 60_000);
    const candidates: LavaPaymentIntent[] = [];
    let startingAfter: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const search = await this.lava.searchPaymentIntents(
        email,
        startingAfter,
      );
      if (search.status !== 'success') {
        await this.paymentIntentIncident(
          row.id,
          row.accountId,
          'payment_intent_search_failed',
          { searchStatus: search.status, page },
        );
        return null;
      }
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
          (providerCreatedAt !== null &&
            (providerCreatedAt < expected || providerCreatedAt > latest))
        ) {
          continue;
        }
        const linked =
          await this.billing.findPaymentIntentByProviderPaymentIntentId(
            'lava',
            candidate.id,
          );
        if (linked && linked.id !== row.id) {
          continue;
        }
        candidates.push(candidate);
      }
      if (!search.data.hasMore) {
        startingAfter = undefined;
        break;
      }
      startingAfter = search.data.data.at(-1)?.id;
      if (!startingAfter) {
        await this.paymentIntentIncident(
          row.id,
          row.accountId,
          'payment_intent_search_cursor_missing',
        );
        return null;
      }
      if (page === 9) {
        await this.paymentIntentIncident(
          row.id,
          row.accountId,
          'payment_intent_search_truncated',
          { pages: page + 1 },
        );
        return null;
      }
    }
    if (startingAfter !== undefined) {
      await this.paymentIntentIncident(
        row.id,
        row.accountId,
        'payment_intent_search_truncated',
      );
      return null;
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
      await this.database.db.transaction(async (tx) => {
        await this.billing.updatePaymentIntentInTransaction(tx, row.id, {
          ...(row.providerPaymentIntentId === null
            ? { providerPaymentIntentId: provider.id }
            : {}),
          status: mapped,
        });
        if (mapped === 'failed' || mapped === 'cancelled') {
          await this.billing.appendFinancialEventInTransaction(tx, {
            accountId: row.accountId,
            provider: row.provider,
            dedupeKey: `lava:payment-failed:${row.id}`,
            type: 'payment_failed',
            paymentIntentId: row.id,
            amountMinor: row.amountMinor,
            currency: row.currency,
            occurredAt:
              date(provider.processedAt) ??
              date(provider.createdAt) ??
              new Date(),
          });
        }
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

  private async failTask(
    taskType: string,
    entityId: string,
    error: string,
    maxAttempts = TASK_MAX_ATTEMPTS,
  ): Promise<{ blocked: boolean; attempts: number }> {
    return this.database.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(reconciliationTasks)
        .where(
          and(
            eq(reconciliationTasks.taskType, taskType),
            eq(reconciliationTasks.entityId, entityId),
          ),
        )
        .for('update');
      if (existing?.blocked) {
        return { blocked: true, attempts: existing.attempts };
      }
      const attempts = (existing?.attempts ?? 0) + 1;
      const blocked = attempts >= maxAttempts;
      const delay = Math.min(
        TASK_BACKOFF_BASE_MS * 2 ** Math.min(attempts - 1, 10),
        TASK_BACKOFF_MAX_MS,
      );
      const now = new Date();
      const values = {
        attempts,
        blocked,
        nextAttemptAt: blocked ? null : new Date(now.getTime() + delay),
        lastError: error.slice(0, 500),
        updatedAt: now,
      };
      if (existing) {
        await tx
          .update(reconciliationTasks)
          .set(values)
          .where(eq(reconciliationTasks.id, existing.id));
      } else {
        await tx.insert(reconciliationTasks).values({
          taskType,
          entityId,
          ...values,
        });
      }
      return { blocked, attempts };
    });
  }

  private async recordCancellationIncident(
    incident: { dedupeKey: string; accountId: string | null; subscriptionId: string | null; providerSubscriptionId: string | null },
    reason: string,
    details: unknown,
  ): Promise<void> {
    await this.incidents.record({
      provider: 'lava',
      type: 'subscription_cancel',
      dedupeKey: incident.dedupeKey,
      accountId: incident.accountId,
      subscriptionId: incident.subscriptionId,
      providerSubscriptionId: incident.providerSubscriptionId,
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

