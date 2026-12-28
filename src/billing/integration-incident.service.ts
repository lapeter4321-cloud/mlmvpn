import { Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import type { BillingTransaction } from './billing.repository.js';
import {
  integrationIncidentHistory,
  integrationIncidents,
  reconciliationTasks,
} from './schema.js';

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

type IncidentRow = typeof integrationIncidents.$inferSelect;

@Injectable()
export class IntegrationIncidentService {
  constructor(private readonly database: DatabaseService) {}

  async record(input: RecordIntegrationIncidentInput): Promise<IncidentRow> {
    return this.database.db.transaction(async (tx) => {
      const [created] = await tx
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
        await this.addHistory(tx, created.id, 'opened', null, input.details);
        return created;
      }
      const [existing] = await tx
        .select()
        .from(integrationIncidents)
        .where(eq(integrationIncidents.dedupeKey, input.dedupeKey))
        .for('update');
      if (!existing) {
        throw new Error('Could not create or find the integration incident');
      }
      if (existing.status === 'resolved') {
        const [updated] = await tx
          .update(integrationIncidents)
          .set({
            status: 'open',
            reason: input.reason,
            details: input.details ?? null,
            resolutionNote: null,
            resolvedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(integrationIncidents.id, existing.id))
          .returning();
        await this.addHistory(
          tx,
          existing.id,
          'reopened',
          null,
          input.details,
        );
        return updated ?? existing;
      }
      if (existing.reason !== input.reason) {
        const [updated] = await tx
          .update(integrationIncidents)
          .set({
            reason: input.reason,
            details: input.details ?? existing.details,
            updatedAt: new Date(),
          })
          .where(eq(integrationIncidents.id, existing.id))
          .returning();
        await this.addHistory(
          tx,
          existing.id,
          'recurrence',
          null,
          input.details,
        );
        return updated ?? existing;
      }
      return existing;
    });
  }

  async listOpen(type?: string, limit = 100): Promise<IncidentRow[]> {
    const conditions = [eq(integrationIncidents.status, 'open')];
    if (type) {
      conditions.push(eq(integrationIncidents.type, type));
    }
    return this.database.db
      .select()
      .from(integrationIncidents)
      .where(and(...conditions))
      .orderBy(integrationIncidents.createdAt)
      .limit(limit);
  }

  /**
   * Open incidents whose reconciliation task is absent, unblocked and due.
   * Task scheduling prevents a stuck incident from starving newer work.
   */
  async listOpenDue(
    type: string,
    taskType: string,
    limit = 100,
  ): Promise<IncidentRow[]> {
    const now = new Date();
    const rows = await this.database.db
      .select({ incident: integrationIncidents })
      .from(integrationIncidents)
      .leftJoin(
        reconciliationTasks,
        and(
          eq(reconciliationTasks.taskType, taskType),
          eq(reconciliationTasks.entityId, integrationIncidents.id),
        ),
      )
      .where(
        and(
          eq(integrationIncidents.status, 'open'),
          eq(integrationIncidents.type, type),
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
        sql`coalesce(${reconciliationTasks.nextAttemptAt}, ${integrationIncidents.createdAt})`,
        asc(integrationIncidents.createdAt),
      )
      .limit(limit);
    return rows.map((row) => row.incident);
  }

  async findById(id: string): Promise<IncidentRow | undefined> {
    const [row] = await this.database.db
      .select()
      .from(integrationIncidents)
      .where(eq(integrationIncidents.id, id));
    return row;
  }

  async findByDedupeKey(
    dedupeKey: string,
  ): Promise<IncidentRow | undefined> {
    const [row] = await this.database.db
      .select()
      .from(integrationIncidents)
      .where(eq(integrationIncidents.dedupeKey, dedupeKey));
    return row;
  }

  async resolve(id: string, note: string | null = null): Promise<IncidentRow> {
    return this.database.db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(integrationIncidents)
        .where(eq(integrationIncidents.id, id))
        .for('update');
      if (!existing) {
        throw new NotFoundException('Integration incident not found');
      }
      if (existing.status === 'resolved') {
        return existing;
      }
      const now = new Date();
      const [updated] = await tx
        .update(integrationIncidents)
        .set({
          status: 'resolved',
          resolutionNote: note,
          resolvedAt: now,
          updatedAt: now,
        })
        .where(eq(integrationIncidents.id, id))
        .returning();
      await this.addHistory(tx, id, 'resolved', note, null);
      return updated ?? existing;
    });
  }

  async history(id: string): Promise<
    (typeof integrationIncidentHistory.$inferSelect)[]
  > {
    return this.database.db
      .select()
      .from(integrationIncidentHistory)
      .where(eq(integrationIncidentHistory.incidentId, id))
      .orderBy(desc(integrationIncidentHistory.createdAt));
  }

  private async addHistory(
    tx: BillingTransaction,
    incidentId: string,
    action: 'opened' | 'reopened' | 'resolved' | 'note' | 'recurrence',
    note: string | null,
    details: unknown,
  ): Promise<void> {
    await tx.insert(integrationIncidentHistory).values({
      incidentId,
      action,
      note,
      details: details ?? null,
    });
  }
}
