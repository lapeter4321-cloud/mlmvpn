import { Injectable } from '@nestjs/common';
import { BillingRepository } from './billing.repository.js';
import { LavaClient } from './lava/lava.client.js';
import { IntegrationIncidentService } from './integration-incident.service.js';

export interface SubscriptionCancellationOutcome {
  subscriptionId: string;
  providerSubscriptionId: string;
  outcome: 'accepted' | 'incident';
}

function safeReason(value: string): string {
  return value.split(String.fromCharCode(0)).join('').slice(0, 500);
}

/**
 * Deletion-side Lava cancellation. The account deletion is already committed
 * and terminal before this runs; uncertain/error outcomes become durable open
 * integration incidents for reconciliation (M3-06), never a failed deletion.
 */
@Injectable()
export class LavaSubscriptionCancellationService {
  constructor(
    private readonly billing: BillingRepository,
    private readonly lava: LavaClient,
    private readonly incidents: IntegrationIncidentService,
  ) {}

  async cancelForDeletedAccount(
    accountId: string,
  ): Promise<SubscriptionCancellationOutcome[]> {
    const subscriptions =
      await this.billing.findActiveLavaSubscriptions(accountId);
    const outcomes: SubscriptionCancellationOutcome[] = [];
    const futurePeriods = await this.billing.findFutureActivePaidPeriods(
      accountId,
      new Date(),
    );
    for (const period of futurePeriods) {
      await this.incidents.record({
        provider: 'lava',
        type: 'future_period_refund',
        dedupeKey: `lava:future-period-refund:${period.id}`,
        accountId,
        reason: 'full_refund_before_period_start',
        details: {
          periodId: period.id,
          paymentId: period.paymentId,
          renewalId: period.renewalId,
          startAt: period.startAt.toISOString(),
          endAt: period.endAt.toISOString(),
        },
      });
    }

    for (const subscription of subscriptions) {
      let result;
      try {
        result = await this.lava.cancelSubscription(
          subscription.providerSubscriptionId,
        );
      } catch (error) {
        await this.recordIncident(
          accountId,
          subscription.id,
          subscription.providerSubscriptionId,
          'exception',
          {
            message: safeReason(
              error instanceof Error ? error.message : String(error),
            ),
          },
        );
        outcomes.push({
          subscriptionId: subscription.id,
          providerSubscriptionId: subscription.providerSubscriptionId,
          outcome: 'incident',
        });
        continue;
      }
      if (result.status === 'success') {
        outcomes.push({
          subscriptionId: subscription.id,
          providerSubscriptionId: subscription.providerSubscriptionId,
          outcome: 'accepted',
        });
        continue;
      }
      await this.recordIncident(
        accountId,
        subscription.id,
        subscription.providerSubscriptionId,
        result.status === 'unknown'
          ? `unknown:${result.error.kind}`
          : `rejected:${result.error.kind}`,
        {
          message: safeReason(result.error.message),
          code: result.error.code,
          httpStatus: result.error.httpStatus,
        },
      );
      outcomes.push({
        subscriptionId: subscription.id,
        providerSubscriptionId: subscription.providerSubscriptionId,
        outcome: 'incident',
      });
    }
    return outcomes;
  }

  private async recordIncident(
    accountId: string,
    subscriptionId: string,
    providerSubscriptionId: string,
    reason: string,
    details: unknown,
  ): Promise<void> {
    await this.incidents.record({
      provider: 'lava',
      type: 'subscription_cancel',
      dedupeKey: `lava:subscription-cancel:${providerSubscriptionId}`,
      accountId,
      subscriptionId,
      providerSubscriptionId,
      reason,
      details,
    });
  }
}
