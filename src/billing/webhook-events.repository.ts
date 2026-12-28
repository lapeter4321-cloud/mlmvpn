import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { webhookEvents } from './schema.js';

export interface StoreWebhookEventInput {
  provider: string;
  eventId: string | null;
  eventType: string | null;
  eventVersion: number | null;
  providerCreatedAt: Date | null;
  deliveryAttempt: number | null;
  dedupeKey: string;
  rawBody: string | null;
  rawBodyBase64: string;
  rawBodySha256: string;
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
        dedupeKey: input.dedupeKey,
        rawBody: input.rawBody,
        rawBodyBase64: input.rawBodyBase64,
        rawBodySha256: input.rawBodySha256,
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

    const [existing] = await this.database.db
      .select()
      .from(webhookEvents)
      .where(eq(webhookEvents.dedupeKey, input.dedupeKey));
    if (existing) {
      return { event: existing, created: false };
    }
    throw new Error('Could not create or find the webhook event');
  }
}
