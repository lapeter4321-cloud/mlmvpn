import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../db/database.service.js';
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
    return this.database.db.transaction(async (tx) => {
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
    });
  }

  async recalculateForFundingChange(accountId: string): Promise<void> {
    await this.qualification.recalculate(accountId);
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
