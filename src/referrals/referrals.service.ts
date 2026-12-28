import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { users } from '../users/schema.js';
import { QualificationEngine } from './qualification.engine.js';
import {
  ReferralRepository,
  type AccountReferralRemoval,
  type ParentChange,
  type ReferralTransaction,
} from './referrals.repository.js';

/**
 * Coordinates referral structure changes with qualification recalculation in
 * the same transaction. The repository owns the forest lock; the engine's
 * transaction-scoped entry point runs only after it is held.
 */
@Injectable()
export class ReferralService {
  constructor(
    private readonly database: DatabaseService,
    private readonly referrals: ReferralRepository,
    private readonly qualification: QualificationEngine,
  ) {}

  async setParent(accountId: string, parentId: string): Promise<ParentChange> {
    return this.database.db.transaction((tx) =>
      this.setParentInTransaction(tx, accountId, parentId),
    );
  }

  /**
   * Transaction-scoped structural change plus qualification recalculation.
   * The caller must commit/rollback the transaction and may include other
   * work (for example new-account registration).
   */
  async setParentInTransaction(
    tx: ReferralTransaction,
    accountId: string,
    parentId: string,
  ): Promise<ParentChange> {
    const change = await this.referrals.setParentInTransaction(
      tx,
      accountId,
      parentId,
    );
    if (!change.changed) {
      return change;
    }

    // The moved account's own Q may be stale or never evaluated; refresh it
    // first, then recalculate the old and new parent chains.
    await this.qualification.recalculateInTransaction(tx, accountId);
    if (
      change.previousParentId &&
      change.previousParentId !== parentId
    ) {
      await this.qualification.recalculateInTransaction(
        tx,
        change.previousParentId,
      );
    }
    await this.qualification.recalculateInTransaction(tx, parentId);
    return change;
  }

  async recalculateForFundingChange(accountId: string): Promise<void> {
    await this.qualification.recalculate(accountId);
  }

  /**
   * Initial/repair pass: evaluate every active account once. Recalculation is
   * idempotent and propagates upward, so the pass can be rerun safely. Real
   * paid-period facts arrive with the M3 FundingFactPort implementation.
   */
  async backfillQualifications(): Promise<number> {
    const accounts = await this.database.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.status, 'active'));
    for (const account of accounts) {
      await this.qualification.recalculate(account.id);
    }
    return accounts.length;
  }

  async removeAccountInTransaction(
    tx: ReferralTransaction,
    accountId: string,
  ): Promise<AccountReferralRemoval> {
    return this.referrals.removeAccountInTransaction(tx, accountId);
  }

  async recalculateAfterAccountDeletion(
    tx: ReferralTransaction,
    accountId: string,
    formerParentId: string | null,
  ): Promise<void> {
    // The account row is now deleted; clear its current Q and record the
    // inactive result. The former parent chain must be recalculated
    // explicitly because the node's edge is already gone.
    await this.qualification.recalculateInTransaction(tx, accountId);
    if (formerParentId) {
      await this.qualification.recalculateInTransaction(tx, formerParentId);
    }
  }
}
