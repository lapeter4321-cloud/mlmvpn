import { randomBytes } from 'node:crypto';
import { clearInterval, setInterval } from 'node:timers';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { eq, lte } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import { ReferralLinkService } from './referral-links.service.js';
import {
  type ReferralTransaction,
} from './referrals.repository.js';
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
export class PendingReferralService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PendingReferralService.name);
  private cleanupTimer: NodeJS.Timeout | undefined;

  constructor(
    private readonly database: DatabaseService,
    private readonly links: ReferralLinkService,
    private readonly referrals: ReferralService,
  ) {}

  private magicKey(handle: string): string {
    return `magic:${handle}`;
  }

  oidcKey(state: string): string {
    return `oidc:${state}`;
  }

  async rememberForOidc(state: string, token?: string): Promise<void> {
    await this.remember(this.oidcKey(state), token);
  }

  async clearForOidc(state: string): Promise<void> {
    await this.clear(this.oidcKey(state));
  }

  /**
   * The magic-link token is bound to a random per-request handle stored in an
   * HttpOnly cookie. Another browser cannot write a pending token for a victim
   * email: it would have a different handle and the victim's cookie is absent.
   */
  async createMagicLinkHandle(token: string): Promise<string> {
    const handle = randomBytes(24).toString('base64url');
    await this.remember(this.magicKey(handle), token);
    return handle;
  }

  async clearForMagicLink(handle: string): Promise<void> {
    await this.clear(this.magicKey(handle));
  }

  async clearForMagicLinkInTransaction(
    tx: ReferralTransaction,
    handle: string,
  ): Promise<void> {
    await tx
      .delete(pendingReferrals)
      .where(eq(pendingReferrals.key, this.magicKey(handle)));
  }

  async clearForOidcInTransaction(
    tx: ReferralTransaction,
    state: string,
  ): Promise<void> {
    await tx
      .delete(pendingReferrals)
      .where(eq(pendingReferrals.key, this.oidcKey(state)));
  }

  async attachForNewMagicLinkInTransaction(
    tx: ReferralTransaction,
    handle: string,
    accountId: string,
  ): Promise<boolean> {
    return this.attachForNewAccountInTransaction(
      tx,
      this.magicKey(handle),
      accountId,
    );
  }

  async attachForNewOidcInTransaction(
    tx: ReferralTransaction,
    state: string,
    accountId: string,
  ): Promise<boolean> {
    return this.attachForNewAccountInTransaction(
      tx,
      this.oidcKey(state),
      accountId,
    );
  }

  onModuleInit(): void {
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpired().catch((error) => {
        this.logger.warn(
          `Pending referral cleanup failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }, 5 * 60 * 1000);
    this.cleanupTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = undefined;
    }
  }

  async cleanupExpired(now = new Date()): Promise<number> {
    const deleted = await this.database.db
      .delete(pendingReferrals)
      .where(lte(pendingReferrals.expiresAt, now))
      .returning({ key: pendingReferrals.key });
    return deleted.length;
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

  private async attachForNewAccountInTransaction(
    tx: ReferralTransaction,
    key: string,
    accountId: string,
  ): Promise<boolean> {
    const [pending] = await tx
      .select({
        referralToken: pendingReferrals.referralToken,
        expiresAt: pendingReferrals.expiresAt,
      })
      .from(pendingReferrals)
      .where(eq(pendingReferrals.key, key));

    if (!pending) {
      return false;
    }
    await tx
      .delete(pendingReferrals)
      .where(eq(pendingReferrals.key, key));
    if (pending.expiresAt <= new Date()) {
      return false;
    }

    const inviterId = await this.links.resolveInviterIdInTransaction(
      tx,
      pending.referralToken,
    );
    if (!inviterId) {
      return false;
    }
    try {
      await this.referrals.setParentInTransaction(tx, accountId, inviterId);
      return true;
    } catch (error) {
      if (
        error instanceof BadRequestException ||
        error instanceof ConflictException ||
        error instanceof NotFoundException
      ) {
        this.logger.warn(
          `Referral token was not applied to new account ${accountId}: ${error.message}`,
        );
        return false;
      }
      throw error;
    }
  }
}
