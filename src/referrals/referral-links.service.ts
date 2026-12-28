import { randomBytes } from 'node:crypto';
import process from 'node:process';
import { Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { users } from '../users/schema.js';
import {
  ReferralRepository,
  type ReferralTransaction,
} from './referrals.repository.js';
import { ReferralService } from './referrals.service.js';
import { referralLinks } from './schema.js';

export interface ReferralLink {
  token: string;
  url: string;
}

@Injectable()
export class ReferralLinkService {
  constructor(
    private readonly database: DatabaseService,
    private readonly linksRepository: ReferralRepository,
    private readonly referrals: ReferralService,
  ) {}

  /**
   * Issue the caller's personal link. Issuing is idempotent: one stable token
   * per account, so concurrent requests cannot create multiple public links.
   */
  async issue(accountId: string): Promise<ReferralLink> {
    return this.database.db.transaction(async (tx) => {
      await this.linksRepository.lockForest(tx);
      const [account] = await tx
        .select({ status: users.status })
        .from(users)
        .where(eq(users.id, accountId));
      if (!account || account.status !== 'active') {
        throw new NotFoundException('Active account not found');
      }

      const [existing] = await tx
        .select({ token: referralLinks.token })
        .from(referralLinks)
        .where(eq(referralLinks.accountId, accountId));
      if (existing) {
        return this.present(existing.token);
      }

      for (let attempt = 0; attempt < 3; attempt += 1) {
        const token = randomBytes(32).toString('base64url');
        await tx
          .insert(referralLinks)
          .values({ accountId, token })
          .onConflictDoNothing();
        const [row] = await tx
          .select({ token: referralLinks.token })
          .from(referralLinks)
          .where(eq(referralLinks.accountId, accountId));
        if (row) {
          return this.present(row.token);
        }
      }
      throw new Error('Could not allocate a unique referral token');
    });
  }

  /**
   * Opening/resolving a link is read-only. It reports validity without
   * exposing or changing the inviter; an active inviter is required.
   */
  async resolve(token: string): Promise<boolean> {
    return (await this.findActiveInviter(token)) !== null;
  }

  async resolveInviterId(token: string): Promise<string | null> {
    return this.findActiveInviter(token);
  }

  async resolveInviterIdInTransaction(
    tx: ReferralTransaction,
    token: string,
  ): Promise<string | null> {
    const [row] = await tx
      .select({
        accountId: referralLinks.accountId,
        status: users.status,
      })
      .from(referralLinks)
      .innerJoin(users, eq(users.id, referralLinks.accountId))
      .where(eq(referralLinks.token, token));
    return row?.status === 'active' ? row.accountId : null;
  }

  /**
   * Explicitly attach/reparent the signed-in account to the link owner. The
   * token is revalidated here, not trusted from a previous resolution.
   */
  async attach(accountId: string, token: string): Promise<{ changed: boolean }> {
    const inviterId = await this.findActiveInviter(token);
    if (!inviterId) {
      throw new NotFoundException('Referral link not found');
    }
    const result = await this.referrals.setParent(accountId, inviterId);
    return { changed: result.changed };
  }

  private async findActiveInviter(token: string): Promise<string | null> {
    const [row] = await this.database.db
      .select({
        accountId: referralLinks.accountId,
        status: users.status,
      })
      .from(referralLinks)
      .innerJoin(users, eq(users.id, referralLinks.accountId))
      .where(eq(referralLinks.token, token));
    return row?.status === 'active' ? row.accountId : null;
  }

  private present(token: string): ReferralLink {
    const baseUrl = (process.env.API_BASE_URL ?? 'http://127.0.0.1:3000').replace(
      /\/+$/,
      '',
    );
    return { token, url: `${baseUrl}/r/${token}` };
  }
}
