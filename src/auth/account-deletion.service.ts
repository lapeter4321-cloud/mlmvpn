import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { SignInService } from '@nestjs/authentication';
import { Outbox } from '@nestjs/outbox';
import { and, eq } from 'drizzle-orm';
import { LavaSubscriptionCancellationService } from '../billing/lava-subscription-cancellation.service.js';
import { DatabaseService } from '../db/database.service.js';
import {
  ACCOUNT_DELETED_TOPIC,
  accountDeletedSchema,
} from '../reliability/account-deletion.types.js';
import { ReferralService } from '../referrals/referrals.service.js';
import { externalIdentities, users } from '../users/schema.js';

@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly outbox: Outbox,
    private readonly referrals: ReferralService,
    private readonly signInService: SignInService,
    private readonly subscriptionCancellation: LavaSubscriptionCancellationService,
  ) {}

  async deleteAccount(userId: string): Promise<void> {
    const deletedAt = new Date();
    const payload = accountDeletedSchema.parse({
      userId,
      deletedAt: deletedAt.toISOString(),
    });

    await this.database.db.transaction(async (tx) => {
      // Take the referral forest lock before touching the account row. A
      // concurrent attach takes the same lock before inserting referral FKs;
      // the opposite order could deadlock on the users row/key-share lock.
      const removal = await this.referrals.removeAccountInTransaction(tx, userId);
      const [deleted] = await tx
        .update(users)
        .set({
          status: 'deleted',
          verifiedLoginEmail: null,
          billingEmail: null,
        })
        .where(and(eq(users.id, userId), eq(users.status, 'active')))
        .returning({ id: users.id });
      if (!deleted) {
        throw new NotFoundException('Active account not found');
      }
      await tx
        .delete(externalIdentities)
        .where(eq(externalIdentities.userId, userId));
      await this.referrals.recalculateAfterAccountDeletion(
        tx,
        userId,
        removal.formerParentId,
      );
      await this.outbox.add(tx, {
        topic: ACCOUNT_DELETED_TOPIC,
        payload,
      });
    });

    this.outbox.notify();

    try {
      await this.signInService.signOutEverywhere(userId);
    } catch (error) {
      // The status gate already invalidates every session; log a failed
      // cleanup instead of turning a terminal deletion into a failed response.
      this.logger.error(
        `Failed to revoke sessions after account deletion for ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }

    try {
      await this.subscriptionCancellation.cancelForDeletedAccount(userId);
    } catch (error) {
      // Deletion is terminal. Unknown/error cancellations are recorded as
      // integration incidents by the cancellation service; a throw here is an
      // infrastructure failure worth logging, not a reason to undo deletion.
      this.logger.error(
        `Failed to initiate Lava subscription cancellation for ${userId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
