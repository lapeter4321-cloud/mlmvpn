import { Injectable } from '@nestjs/common';
import { and, asc, eq, lt } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import type { BillingTransaction } from './billing.repository.js';
import { billingPaymentCommands } from './schema.js';

export interface CreatePaymentCommandInput {
  paymentIntentId: string;
  accountId: string;
  provider: string;
  variant: 'one_time' | 'recurring';
  offerId: string;
  amountMinor: number;
  currency: string;
}

export interface UpdatePaymentCommandInput {
  status?: 'pending' | 'succeeded' | 'failed' | 'unknown';
  providerPaymentIntentId?: string | null;
  errorKind?: string | null;
  errorMessage?: string | null;
}

export interface PaymentCommandUpdateResult {
  command: typeof billingPaymentCommands.$inferSelect;
  applied: boolean;
}

@Injectable()
export class BillingPaymentCommandRepository {
  constructor(private readonly database: DatabaseService) {}

  async createInTransaction(
    tx: BillingTransaction,
    input: CreatePaymentCommandInput,
  ): Promise<typeof billingPaymentCommands.$inferSelect> {
    const [created] = await tx
      .insert(billingPaymentCommands)
      .values(input)
      .onConflictDoNothing()
      .returning();
    if (created) {
      return created;
    }
    const [existing] = await tx
      .select()
      .from(billingPaymentCommands)
      .where(
        eq(billingPaymentCommands.paymentIntentId, input.paymentIntentId),
      );
    if (!existing) {
      throw new Error('Could not create or find the payment command');
    }
    return existing;
  }

  async findByPaymentIntentId(
    paymentIntentId: string,
  ): Promise<typeof billingPaymentCommands.$inferSelect | undefined> {
    const [row] = await this.database.db
      .select()
      .from(billingPaymentCommands)
      .where(eq(billingPaymentCommands.paymentIntentId, paymentIntentId));
    return row;
  }

  async findByIdInTransaction(
    tx: BillingTransaction,
    id: string,
  ): Promise<typeof billingPaymentCommands.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingPaymentCommands)
      .where(eq(billingPaymentCommands.id, id));
    return row;
  }

  async findByPaymentIntentIdInTransaction(
    tx: BillingTransaction,
    paymentIntentId: string,
  ): Promise<typeof billingPaymentCommands.$inferSelect | undefined> {
    const [row] = await tx
      .select()
      .from(billingPaymentCommands)
      .where(eq(billingPaymentCommands.paymentIntentId, paymentIntentId));
    return row;
  }

  async updateInTransaction(
    tx: BillingTransaction,
    id: string,
    patch: UpdatePaymentCommandInput,
  ): Promise<PaymentCommandUpdateResult> {
    const [existing] = await tx
      .select()
      .from(billingPaymentCommands)
      .where(eq(billingPaymentCommands.id, id))
      .for('update');
    if (!existing) {
      throw new Error('Payment command not found');
    }
    if (existing.status !== 'pending') {
      return { command: existing, applied: false };
    }
    const [updated] = await tx
      .update(billingPaymentCommands)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(billingPaymentCommands.id, id))
      .returning();
    return {
      command: updated ?? existing,
      applied: updated !== undefined,
    };
  }

  async findStalePending(
    before: Date,
    limit = 20,
  ): Promise<(typeof billingPaymentCommands.$inferSelect)[]> {
    return this.database.db
      .select()
      .from(billingPaymentCommands)
      .where(
        and(
          eq(billingPaymentCommands.status, 'pending'),
          lt(billingPaymentCommands.createdAt, before),
        ),
      )
      .orderBy(asc(billingPaymentCommands.createdAt))
      .limit(limit);
  }
}
