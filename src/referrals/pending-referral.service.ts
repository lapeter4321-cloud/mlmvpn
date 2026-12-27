import { Injectable, Logger, HttpException } from '@nestjs/common';
import { eq, lte } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { normalizeLoginEmail } from '../users/user.js';
import { ReferralLinkService } from './referral-links.service.js';
import { ReferralService } from './referrals.service.js';
import { pendingReferrals } from './schema.js';

const PENDING_REFERRAL_TTL_MS = 15 * 60 * 1000;

/**
 * Carries a referral token through the sign-in/registration transaction, then
 * applies it only when the identity handler actually creates a new account.
 * Existing accounts never reach this path for attachment; they keep the
 * explicit attach/reparent flow.
 */
@Injectable()
export class PendingReferralService {
  private readonly logger = new Logger(PendingReferralService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly links: ReferralLinkService,
    private readonly referrals: ReferralService,
  ) {}

  emailKey(email: string): string {
    return `email:${normalizeLoginEmail(email)}`;
  }

  oidcKey(state: string): string {
    return `oidc:${state}`;
  }

  async rememberForEmail(email: string, token?: string): Promise<void> {
    await this.remember(this.emailKey(email), token);
  }

  async rememberForOidc(state: string, token?: string): Promise<void> {
    await this.remember(this.oidcKey(state), token);
  }

  async clearForEmail(email: string): Promise<void> {
    await this.clear(this.emailKey(email));
  }

  async clearForOidc(state: string): Promise<void> {
    await this.clear(this.oidcKey(state));
  }

  async attachForNewEmail(email: string, accountId: string): Promise<boolean> {
    return this.attachForNewAccount(this.emailKey(email), accountId);
  }

  async attachForNewOidc(state: string, accountId: string): Promise<boolean> {
    return this.attachForNewAccount(this.oidcKey(state), accountId);
  }

  private async remember(key: string, token?: string): Promise<void> {
    if (!token) {
      await this.clear(key);
      return;
    }
    const now = new Date();
    const expiresAt = new Date(now.getTime() + PENDING_REFERRAL_TTL_MS);
    await this.database.db.transaction(async (tx) => {
      await tx
        .delete(pendingReferrals)
        .where(lte(pendingReferrals.expiresAt, now));
      await tx
        .insert(pendingReferrals)
        .values({ key, referralToken: token, expiresAt })
        .onConflictDoUpdate({
          target: pendingReferrals.key,
          set: { referralToken: token, expiresAt },
        });
    });
  }

  private async clear(key: string): Promise<void> {
    await this.database.db
      .delete(pendingReferrals)
      .where(eq(pendingReferrals.key, key));
  }

  private async attachForNewAccount(
    key: string,
    accountId: string,
  ): Promise<boolean> {
    const [pending] = await this.database.db
      .select({
        referralToken: pendingReferrals.referralToken,
        expiresAt: pendingReferrals.expiresAt,
      })
      .from(pendingReferrals)
      .where(eq(pendingReferrals.key, key));

    if (!pending) {
      return false;
    }
    await this.clear(key);
    if (pending.expiresAt <= new Date()) {
      return false;
    }

    const inviterId = await this.links.resolveInviterId(pending.referralToken);
    if (!inviterId) {
      return false;
    }
    try {
      await this.referrals.setParent(accountId, inviterId);
      return true;
    } catch (error) {
      if (error instanceof HttpException) {
        this.logger.warn(
          `Referral token was not applied to new account ${accountId}: ${error.message}`,
        );
        return false;
      }
      throw error;
    }
  }
}
