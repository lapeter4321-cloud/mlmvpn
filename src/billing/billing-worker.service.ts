import {
  HttpException,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { and, asc, eq, isNull, lte, or } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import type { LavaWebhookEnvelope } from './lava-webhook.service.js';
import { LavaWebhookProcessor, WebhookProcessingIncident } from './lava-webhook-processor.js';
import { LavaReconciliationService } from './lava-reconciliation.service.js';
import { IntegrationIncidentService } from './integration-incident.service.js';
import { PaymentInitiationService } from './payment-initiation.service.js';
import { webhookEvents } from './schema.js';

type WebhookEvent = typeof webhookEvents.$inferSelect;

const PROCESSING_LEASE_MS = 5 * 60_000;
const MAX_PROCESSING_ATTEMPTS = 10;
const RETRY_BASE_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;
const WORKER_INTERVAL_MS = 15_000;

export interface BillingWorkerRunResult {
  inboxHandled: number;
  inboxIncidents: number;
  inboxRetried: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function envelope(value: unknown): LavaWebhookEnvelope | null {
  if (!isRecord(value)) {
    return null;
  }
  const data = isRecord(value.data) ? value.data : null;
  const object = data && isRecord(data.object) ? data.object : null;
  const eventId = stringValue(value.eventId);
  const eventType = stringValue(value.eventType);
  const createdAt = stringValue(value.createdAt);
  if (
    value.version !== 3 ||
    !eventId ||
    !eventType ||
    !createdAt ||
    !object
  ) {
    return null;
  }
  return {
    version: 3,
    eventId,
    eventType,
    createdAt,
    data: { object },
  };
}

function bounded(value: string, limit = 500): string {
  return value
    .split(String.fromCharCode(0))
    .join('')
    .slice(0, limit);
}

/**
 * Background billing worker. It claims stored webhooks, applies their ledger
 * effects idempotently, reconciles unknown provider outcomes by read/search,
 * confirms deletion cancellations and recalculates expired qualifications.
 * Unknown provider commands are never blindly repeated; active subscriptions
 * are re-read before a cancellation retry.
 */
@Injectable()
export class BillingWorkerService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(BillingWorkerService.name);
  private interval: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly database: DatabaseService,
    private readonly processor: LavaWebhookProcessor,
    private readonly reconciliation: LavaReconciliationService,
    private readonly payments: PaymentInitiationService,
    private readonly incidents: IntegrationIncidentService,
  ) {}

  onApplicationBootstrap(): void {
    this.interval = setInterval(() => {
      void this.runScheduled();
    }, WORKER_INTERVAL_MS);
    this.logger.log(`Billing worker scheduled every ${WORKER_INTERVAL_MS} ms.`);
  }

  onApplicationShutdown(): void {
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
  }

  private async runScheduled(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      await this.runOnce();
    } catch (error) {
      this.logger.error(
        'Billing worker run failed',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }

  async runOnce(): Promise<BillingWorkerRunResult> {
    await this.safeReconcile('stale payment commands', () =>
      this.payments.recoverStalePaymentCommands(),
    );
    await this.safeReconcile('unknown payment intents', () =>
      this.reconciliation.reconcileUnknownPaymentIntents(),
    );
    await this.safeReconcile('pending payment intents', () =>
      this.reconciliation.reconcilePendingPaymentIntents(),
    );
    await this.safeReconcile('unknown renewals', () =>
      this.reconciliation.reconcileUnknownRenewals(),
    );
    await this.safeReconcile('missed renewals', () =>
      this.reconciliation.reconcileMissedRenewals(),
    );
    await this.safeReconcile('unknown subscriptions', () =>
      this.reconciliation.reconcileUnknownSubscriptions(),
    );
    await this.safeReconcile('cancellation incidents', () =>
      this.reconciliation.reconcileCancellationIncidents(),
    );
    await this.safeReconcile('deleted-account subscriptions', () =>
      this.reconciliation.reconcileDeletedAccountSubscriptions(),
    );
    const inbox = await this.processWebhookInbox();
    await this.safeReconcile('expired qualifications', () =>
      this.reconciliation.recalculateExpiredQualifications(),
    );
    return inbox;
  }

  private async safeReconcile(
    label: string,
    operation: () => Promise<number>,
  ): Promise<void> {
    try {
      await operation();
    } catch (error) {
      this.logger.error(
        `Billing reconciliation failed (${label})`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async processWebhookInbox(limit = 50): Promise<BillingWorkerRunResult> {
    const result: BillingWorkerRunResult = {
      inboxHandled: 0,
      inboxIncidents: 0,
      inboxRetried: 0,
    };
    for (let index = 0; index < limit; index += 1) {
      const event = await this.claimNextInboxEvent();
      if (!event) {
        break;
      }
      const normalized = envelope(event.normalizedEvent);
      if (!normalized) {
        await this.recordEventIncident(event, 'invalid_stored_envelope');
        await this.markProcessed(event.id);
        result.inboxIncidents += 1;
        continue;
      }
      try {
        await this.processor.apply(event, normalized);
        await this.markProcessed(event.id);
        result.inboxHandled += 1;
      } catch (error) {
        if (
          error instanceof WebhookProcessingIncident ||
          error instanceof HttpException
        ) {
          await this.recordEventIncident(
            event,
            error instanceof WebhookProcessingIncident
              ? error.reason
              : error.message,
            error instanceof WebhookProcessingIncident ? error.details : null,
          );
          await this.markProcessed(event.id);
          result.inboxIncidents += 1;
          continue;
        }
        await this.scheduleRetry(event, error);
        if (event.processingAttempts >= MAX_PROCESSING_ATTEMPTS) {
          await this.recordEventIncident(
            event,
            'processing_attempts_exhausted',
            {
              message: error instanceof Error ? error.message : String(error),
            },
          );
          await this.markProcessed(event.id);
          result.inboxIncidents += 1;
        } else {
          result.inboxRetried += 1;
        }
      }
    }
    return result;
  }

  private async claimNextInboxEvent(): Promise<WebhookEvent | null> {
    const now = new Date();
    return this.database.db.transaction(async (tx) => {
      const [event] = await tx
        .select()
        .from(webhookEvents)
        .where(
          and(
            eq(webhookEvents.status, 'inbox'),
            isNull(webhookEvents.processedAt),
            or(
              isNull(webhookEvents.nextProcessingAt),
              lte(webhookEvents.nextProcessingAt, now),
            ),
          ),
        )
        .orderBy(asc(webhookEvents.receivedAt))
        .limit(1)
        .for('update');
      if (!event) {
        return null;
      }
      const attempts = event.processingAttempts + 1;
      await tx
        .update(webhookEvents)
        .set({
          processingAttempts: attempts,
          nextProcessingAt: new Date(now.getTime() + PROCESSING_LEASE_MS),
        })
        .where(eq(webhookEvents.id, event.id));
      return { ...event, processingAttempts: attempts };
    });
  }

  private async markProcessed(id: string): Promise<void> {
    await this.database.db
      .update(webhookEvents)
      .set({
        processedAt: new Date(),
        nextProcessingAt: null,
        lastProcessingError: null,
      })
      .where(eq(webhookEvents.id, id));
  }

  private async scheduleRetry(
    event: WebhookEvent,
    error: unknown,
  ): Promise<void> {
    const message =
      error instanceof Error ? error.message : String(error);
    const exponent = Math.max(0, event.processingAttempts - 1);
    const delay = Math.min(
      RETRY_BASE_MS * 2 ** Math.min(exponent, 10),
      RETRY_MAX_MS,
    );
    await this.database.db
      .update(webhookEvents)
      .set({
        lastProcessingError: bounded(message),
        nextProcessingAt: new Date(Date.now() + delay),
      })
      .where(eq(webhookEvents.id, event.id));
  }

  private async recordEventIncident(
    event: WebhookEvent,
    reason: string,
    details: unknown = null,
  ): Promise<void> {
    await this.incidents.record({
      provider: event.provider,
      type: 'webhook_processing',
      dedupeKey: `lava:webhook-processing:${event.eventId ?? event.id}`,
      reason: bounded(reason),
      details: {
        webhookEventId: event.id,
        providerEventId: event.eventId,
        eventType: event.eventType,
        details,
      },
    });
  }
}
