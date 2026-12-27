import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Database } from '../db/database.service.js';
import { DatabaseService } from '../db/database.service.js';
import { users } from '../users/schema.js';
import { referralEdges, referralHistory, referralLinks } from './schema.js';

export type ReferralTransaction = Parameters<
  Parameters<Database['transaction']>[0]
>[0];

export interface ParentChange {
  changed: boolean;
  previousParentId: string | null;
}

export interface AccountReferralRemoval {
  formerParentId: string | null;
}

/**
 * Referral forest mutations. All structural writes take the same transaction
 * advisory lock, so concurrent reparent/delete calls cannot form a cycle.
 */
@Injectable()
export class ReferralRepository {
  constructor(private readonly database: DatabaseService) {}

  async setParent(accountId: string, parentId: string): Promise<ParentChange> {
    return this.database.db.transaction((tx) =>
      this.setParentInTransaction(tx, accountId, parentId),
    );
  }

  /**
   * Transaction-scoped structural write. The caller must keep the
   * transaction open for any qualification recalculation and commit.
   */
  async setParentInTransaction(
    tx: ReferralTransaction,
    accountId: string,
    parentId: string,
  ): Promise<ParentChange> {
    await this.lockForest(tx);
    if (accountId === parentId) {
      throw new BadRequestException('An account cannot be its own parent');
    }

    const [account] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, accountId));
    if (!account || account.status !== 'active') {
      throw new NotFoundException('Active account not found');
    }
    const [parent] = await tx
      .select({ status: users.status })
      .from(users)
      .where(eq(users.id, parentId));
    if (!parent || parent.status !== 'active') {
      throw new NotFoundException('Active inviter not found');
    }

    const [edge] = await tx
      .select({ parentId: referralEdges.parentId })
      .from(referralEdges)
      .where(eq(referralEdges.accountId, accountId));
    const previousParentId = edge?.parentId ?? null;
    if (previousParentId === parentId) {
      return { changed: false, previousParentId };
    }

    await this.assertNoCycle(tx, accountId, parentId);
    await tx
      .insert(referralEdges)
      .values({ accountId, parentId })
      .onConflictDoUpdate({
        target: referralEdges.accountId,
        set: { parentId, updatedAt: new Date() },
      });
    await tx.insert(referralHistory).values({
      accountId,
      previousParentId,
      newParentId: parentId,
      action: previousParentId ? 'reparent' : 'attach',
    });
    return { changed: true, previousParentId };
  }

  async removeAccount(accountId: string): Promise<AccountReferralRemoval> {
    return this.database.db.transaction((tx) =>
      this.removeAccountInTransaction(tx, accountId),
    );
  }

  /**
   * Called inside the account-deletion transaction (M1-04): remove the node's
   * current edge and make its direct referrals roots, preserving subtrees and
   * history. The global lock keeps a concurrent reparent from reintroducing a
   * deleted node.
   */
  async removeAccountInTransaction(
    tx: ReferralTransaction,
    accountId: string,
  ): Promise<AccountReferralRemoval> {
    await this.lockForest(tx);
    const [edge] = await tx
      .select({ parentId: referralEdges.parentId })
      .from(referralEdges)
      .where(eq(referralEdges.accountId, accountId));
    const formerParentId = edge?.parentId ?? null;
    const children = await tx
      .select({ accountId: referralEdges.accountId })
      .from(referralEdges)
      .where(eq(referralEdges.parentId, accountId));

    await tx
      .delete(referralLinks)
      .where(eq(referralLinks.accountId, accountId));
    await tx.insert(referralHistory).values({
      accountId,
      previousParentId: edge?.parentId ?? null,
      newParentId: null,
      action: 'account_deleted',
    });
    if (edge) {
      await tx
        .delete(referralEdges)
        .where(eq(referralEdges.accountId, accountId));
    }
    if (children.length > 0) {
      await tx.insert(referralHistory).values(
        children.map((child) => ({
          accountId: child.accountId,
          previousParentId: accountId,
          newParentId: null,
          action: 'detach' as const,
        })),
      );
      await tx
        .update(referralEdges)
        .set({ parentId: null, updatedAt: new Date() })
        .where(eq(referralEdges.parentId, accountId));
    }
    return { formerParentId };
  }

  /**
   * Shared with link issuance so it serializes with account deletion and
   * cannot leave a live token behind for a just-deleted account.
   */
  async lockForest(tx: ReferralTransaction): Promise<void> {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('mlmvpn:referral-forest')::bigint)`,
    );
  }

  private async assertNoCycle(
    tx: ReferralTransaction,
    accountId: string,
    parentId: string,
  ): Promise<void> {
    const result = await tx.execute<{ account_id: string }>(sql`
      WITH RECURSIVE ancestors AS (
        SELECT account_id, parent_id
        FROM referral_edges
        WHERE account_id = ${parentId}
        UNION
        SELECT edge.account_id, edge.parent_id
        FROM referral_edges edge
        JOIN ancestors ancestor ON edge.account_id = ancestor.parent_id
      )
      SELECT account_id
      FROM ancestors
      WHERE account_id = ${accountId} OR parent_id = ${accountId}
      LIMIT 1
    `);
    if (result.rows.length > 0) {
      throw new ConflictException(
        'Referral relation would create a cycle',
      );
    }
  }
}
