import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { integrationIncidents } from './schema.js';

export interface RecordIntegrationIncidentInput {
  provider: string;
  type: string;
  dedupeKey: string;
  accountId?: string | null;
  subscriptionId?: string | null;
  providerSubscriptionId?: string | null;
  reason: string;
  details?: unknown;
}

@Injectable()
export class IntegrationIncidentService {
  constructor(private readonly database: DatabaseService) {}

  async record(
    input: RecordIntegrationIncidentInput,
  ): Promise<typeof integrationIncidents.$inferSelect> {
    const [created] = await this.database.db
      .insert(integrationIncidents)
      .values({
        provider: input.provider,
        type: input.type,
        dedupeKey: input.dedupeKey,
        accountId: input.accountId ?? null,
        subscriptionId: input.subscriptionId ?? null,
        providerSubscriptionId: input.providerSubscriptionId ?? null,
        reason: input.reason,
        details: input.details ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (created) {
      return created;
    }
    const [existing] = await this.database.db
      .select()
      .from(integrationIncidents)
      .where(eq(integrationIncidents.dedupeKey, input.dedupeKey));
    if (!existing) {
      throw new Error('Could not create or find the integration incident');
    }
    return existing;
  }
}
