import { Inject, Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { users } from '../users/schema.js';
import { FUNDING_FACT_PORT, type FundingFactPort } from './funding-fact.port.js';
import {
  ReferralRepository,
  type ReferralTransaction,
} from './referrals.repository.js';
import {
  accountQualification,
  qualificationHistory,
  referralEdges,
} from './schema.js';

export const QUALIFIED_DIRECT_REFERRALS = 3;

export type QualificationReason =
  | 'paid_period'
  | 'qualified_referrals'
  | 'no_qualified_basis';

export interface QualificationSnapshot {
  qualified: boolean;
  reason: QualificationReason;
  paidActive: boolean;
  qualifiedDirectReferrals: number;
  evaluatedAt: Date;
}

export interface QualificationRecalculation {
  changed: boolean;
  evaluatedAccountIds: string[];
}

/**
 * Recursive qualification engine.
 *
 * The engine walks upward only while the stored qualification changes. The
 * first node is always evaluated; its parent is evaluated only when that one
 * changed, and so on. The forest advisory lock makes the result consistent
 * with structural mutations (attach/reparent/delete).
 *
 * Funding is intentionally a port: M2 tests use deterministic fixtures and M3
 * supplies the real paid-period fact from the payment ledger.
 */
@Injectable()
export class QualificationEngine {
  constructor(
    private readonly database: DatabaseService,
    private readonly referrals: ReferralRepository,
    @Inject(FUNDING_FACT_PORT) private readonly funding: FundingFactPort,
  ) {}

  async recalculate(accountId: string): Promise<QualificationRecalculation> {
    return this.database.db.transaction(async (tx) => {
      await this.referrals.lockForest(tx);
      return this.recalculateInTransaction(tx, accountId);
    });
  }

  /**
   * Transaction-scoped entry point for structural mutations and funding-fact
   * hooks. The caller must hold the referral forest lock for the transaction.
   */
  async recalculateInTransaction(
    tx: ReferralTransaction,
    accountId: string,
    evaluatedAt = new Date(),
  ): Promise<QualificationRecalculation> {
    return this.recalculateUp(tx, accountId, evaluatedAt);
  }

  private async recalculateUp(
    tx: ReferralTransaction,
    startAccountId: string,
    evaluatedAt: Date,
  ): Promise<QualificationRecalculation> {
    const evaluatedAccountIds: string[] = [];
    let currentId: string | null = startAccountId;
    let changed = false;

    while (currentId) {
      const result = await this.evaluateAndStore(tx, currentId, evaluatedAt);
      evaluatedAccountIds.push(currentId);
      if (result.changed) {
        changed = true;
      }
      if (!result.changed) {
        break;
      }
      const [edge] = await tx
        .select({ parentId: referralEdges.parentId })
        .from(referralEdges)
        .where(eq(referralEdges.accountId, currentId));
      currentId = edge?.parentId ?? null;
    }

    return { changed, evaluatedAccountIds };
  }

  private async evaluateAndStore(
    tx: ReferralTransaction,
    accountId: string,
    evaluatedAt: Date,
  ): Promise<{ changed: boolean }> {
    const [account] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, accountId));
    const [previous] = await tx
      .select({ qualified: accountQualification.qualified })
      .from(accountQualification)
      .where(eq(accountQualification.accountId, accountId));

    if (!account || account.status !== 'active') {
      if (previous) {
        await tx
          .delete(accountQualification)
          .where(eq(accountQualification.accountId, accountId));
      }
      await tx.insert(qualificationHistory).values({
        accountId,
        qualified: false,
        reason: 'inactive',
        paidActive: false,
        qualifiedDirectReferrals: 0,
        evaluatedAt,
      });
      return { changed: previous?.qualified === true };
    }

    const paidActive = await this.funding.hasActivePaidPeriod(
      accountId,
      evaluatedAt,
    );
    const [childCount] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(referralEdges)
      .innerJoin(users, eq(users.id, referralEdges.accountId))
      .innerJoin(
        accountQualification,
        eq(accountQualification.accountId, referralEdges.accountId),
      )
      .where(
        and(
          eq(referralEdges.parentId, accountId),
          eq(users.status, 'active'),
          eq(accountQualification.qualified, true),
        ),
      );
    const qualifiedDirectReferrals = childCount?.count ?? 0;
    const qualified =
      paidActive || qualifiedDirectReferrals >= QUALIFIED_DIRECT_REFERRALS;
    const reason: QualificationReason = paidActive
      ? 'paid_period'
      : qualified
        ? 'qualified_referrals'
        : 'no_qualified_basis';
    const snapshot = {
      qualified,
      reason,
      paidActive,
      qualifiedDirectReferrals,
      evaluatedAt,
    };

    await tx
      .insert(accountQualification)
      .values({ accountId, ...snapshot })
      .onConflictDoUpdate({
        target: accountQualification.accountId,
        set: snapshot,
      });
    await tx.insert(qualificationHistory).values({ accountId, ...snapshot });

    return { changed: (previous?.qualified ?? false) !== qualified };
  }
}
