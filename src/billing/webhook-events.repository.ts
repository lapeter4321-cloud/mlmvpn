import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { webhookEvents } from './schema.js';

export interface StoreWebhookEventInput {
  provider: string;
  eventId: string | null;
  eventType: string | null;
  eventVersion: number | null;
  providerCreatedAt: Date | null;
  deliveryAttempt: number | null;
  rawBody: string;
  headers: Record<string, string | null>;
  signatureVerified: boolean;
  status: 'inbox' | 'quarantine';
  quarantineReason: string | null;
  payload: unknown;
  normalizedEvent: unknown;
}

@Injectable()
export class WebhookEventsRepository {
  constructor(private readonly database: DatabaseService) {}

  async store(input: StoreWebhookEventInput): Promise<{
    event: typeof webhookEvents.$inferSelect;
    created: boolean;
  }> {
    const [created] = await this.database.db
      .insert(webhookEvents)
      .values({
        provider: input.provider,
        eventId: input.eventId,
        eventType: input.eventType,
        eventVersion: input.eventVersion,
        providerCreatedAt: input.providerCreatedAt,
        deliveryAttempt: input.deliveryAttempt,
        rawBody: input.rawBody,
        headers: input.headers,
        signatureVerified: input.signatureVerified,
        status: input.status,
        quarantineReason: input.quarantineReason,
        payload: input.payload,
        normalizedEvent: input.normalizedEvent,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return { event: created, created: true };
    }

    if (input.eventId) {
      const [existing] = await this.database.db
        .select()
        .from(webhookEvents)
        .where(
          and(
            eq(webhookEvents.provider, input.provider),
            eq(webhookEvents.eventId, input.eventId),
          ),
        );
      if (existing) {
        return { event: existing, created: false };
      }
    }
    throw new Error('Could not create or find the webhook event');
  }
}
