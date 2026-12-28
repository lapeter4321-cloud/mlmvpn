import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Database } from '../db/database.service.js';
import { DatabaseService } from '../db/database.service.js';
import { externalIdentities, users } from './schema.js';
import {
  normalizeBillingEmail,
  normalizeLoginEmail,
  type ExternalIdentity,
  type User,
} from './user.js';

type UserRow = typeof users.$inferSelect;
type ExternalIdentityRow = typeof externalIdentities.$inferSelect;
type UserTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

@Injectable()
export class UsersRepository {
  constructor(private readonly database: DatabaseService) {}

  async findById(id: string): Promise<User | null> {
    const [row] = await this.database.db.select().from(users).where(eq(users.id, id));
    return row ? toUser(row) : null;
  }

  async findByVerifiedLoginEmail(email: string): Promise<User | null> {
    const [row] = await this.database.db
      .select()
      .from(users)
      .where(eq(users.verifiedLoginEmail, normalizeLoginEmail(email)));
    return row ? toUser(row) : null;
  }

  async findByVerifiedLoginEmailInTransaction(
    tx: UserTransaction,
    email: string,
  ): Promise<User | null> {
    const [row] = await tx
      .select()
      .from(users)
      .where(eq(users.verifiedLoginEmail, normalizeLoginEmail(email)));
    return row ? toUser(row) : null;
  }

  async createEmailUserInTransaction(
    tx: UserTransaction,
    email: string,
  ): Promise<{ user: User; created: boolean }> {
    const normalized = normalizeLoginEmail(email);
    const [created] = await tx
      .insert(users)
      .values({ verifiedLoginEmail: normalized, status: 'active' })
      .onConflictDoNothing({ target: users.verifiedLoginEmail })
      .returning();
    if (created) {
      return { user: toUser(created), created: true };
    }
    const existing = await this.findByVerifiedLoginEmailInTransaction(
      tx,
      normalized,
    );
    if (!existing) {
      throw new ConflictException('Could not create or find the email account');
    }
    return { user: existing, created: false };
  }

  async createEmailUser(email: string): Promise<User> {
    return this.database.db.transaction(async (tx) => {
      const result = await this.createEmailUserInTransaction(tx, email);
      return result.user;
    });
  }

  async setBillingEmail(userId: string, email: string | null): Promise<User> {
    const normalized = email === null ? null : normalizeBillingEmail(email);
    const [updated] = await this.database.db
      .update(users)
      .set({ billingEmail: normalized })
      .where(eq(users.id, userId))
      .returning();
    if (!updated) {
      throw new NotFoundException('User not found');
    }
    return toUser(updated);
  }

  async findIdentity(provider: string, subject: string): Promise<ExternalIdentity | null> {
    const [row] = await this.database.db
      .select()
      .from(externalIdentities)
      .where(
        and(eq(externalIdentities.provider, provider), eq(externalIdentities.subject, subject)),
      );
    return row ? toIdentity(row) : null;
  }

  async findIdentityByNumericId(
    provider: string,
    externalNumericId: number,
  ): Promise<ExternalIdentity | null> {
    const [row] = await this.database.db
      .select()
      .from(externalIdentities)
      .where(
        and(
          eq(externalIdentities.provider, provider),
          eq(externalIdentities.externalNumericId, externalNumericId),
        ),
      );
    return row ? toIdentity(row) : null;
  }

  async findUserByIdentity(provider: string, subject: string): Promise<User | null> {
    const identity = await this.findIdentity(provider, subject);
    return identity ? this.findById(identity.userId) : null;
  }

  /**
   * Creates a Telegram-only account with no email. The numeric Telegram id is
   * stored separately from the OIDC subject.
   */
  async findOrCreateTelegramUserInTransaction(
    tx: UserTransaction,
    subject: string,
    telegramUserId: number,
  ): Promise<{ user: User; created: boolean }> {
    const [existingIdentity] = await tx
      .select()
      .from(externalIdentities)
      .where(
        and(
          eq(externalIdentities.provider, 'telegram'),
          eq(externalIdentities.subject, subject),
        ),
      );
    if (existingIdentity) {
      const [user] = await tx
        .select()
        .from(users)
        .where(eq(users.id, existingIdentity.userId));
      if (!user) {
        throw new NotFoundException('The account linked to this Telegram identity is missing');
      }
      return { user: toUser(user), created: false };
    }

    const [numericIdentity] = await tx
      .select()
      .from(externalIdentities)
      .where(
        and(
          eq(externalIdentities.provider, 'telegram'),
          eq(externalIdentities.externalNumericId, telegramUserId),
        ),
      );
    if (numericIdentity) {
      throw new ConflictException('This Telegram user ID is already linked to another account');
    }

    const [createdUser] = await tx
      .insert(users)
      .values({ verifiedLoginEmail: null, status: 'active' })
      .returning();
    if (!createdUser) {
      throw new ConflictException('Could not create the Telegram account');
    }
    await tx.insert(externalIdentities).values({
      userId: createdUser.id,
      provider: 'telegram',
      subject,
      externalNumericId: telegramUserId,
    });
    return { user: toUser(createdUser), created: true };
  }

  async findOrCreateTelegramUser(
    subject: string,
    telegramUserId: number,
  ): Promise<User> {
    return this.database.db.transaction(async (tx) => {
      const result = await this.findOrCreateTelegramUserInTransaction(
        tx,
        subject,
        telegramUserId,
      );
      return result.user;
    });
  }

  /**
   * Explicitly attaches a Telegram identity to an existing, signed-in account.
   * It never merges accounts by email.
   */
  async linkTelegramIdentity(
    userId: string,
    subject: string,
    telegramUserId: number,
  ): Promise<User> {
    return this.database.db.transaction(async (tx) => {
      // Lock the account row: account deletion updates this same row. Without
      // FOR UPDATE a link can read "active", deletion can commit, and the link
      // can then attach a fresh Telegram identity to the deleted account.
      const [user] = await tx
        .select()
        .from(users)
        .where(eq(users.id, userId))
        .for('update');
      if (!user || user.status !== 'active') {
        throw new NotFoundException('The signed-in account is not available');
      }

      const [bySubject] = await tx
        .select()
        .from(externalIdentities)
        .where(
          and(
            eq(externalIdentities.provider, 'telegram'),
            eq(externalIdentities.subject, subject),
          ),
        );
      if (bySubject && bySubject.userId !== userId) {
        throw new ConflictException('This Telegram account is already linked to another account');
      }

      const [byNumericId] = await tx
        .select()
        .from(externalIdentities)
        .where(
          and(
            eq(externalIdentities.provider, 'telegram'),
            eq(externalIdentities.externalNumericId, telegramUserId),
          ),
        );
      if (byNumericId && byNumericId.userId !== userId) {
        throw new ConflictException('This Telegram user ID is already linked to another account');
      }
      if (byNumericId && bySubject && byNumericId.subject !== subject) {
        throw new ConflictException('This account already has a different Telegram identity');
      }

      if (bySubject) {
        await tx
          .update(externalIdentities)
          .set({ externalNumericId: telegramUserId })
          .where(eq(externalIdentities.id, bySubject.id));
      } else {
        await tx.insert(externalIdentities).values({
          userId,
          provider: 'telegram',
          subject,
          externalNumericId: telegramUserId,
        });
      }
      return toUser(user);
    });
  }
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    verifiedLoginEmail: row.verifiedLoginEmail,
    billingEmail: row.billingEmail,
    status: row.status,
  };
}

function toIdentity(row: ExternalIdentityRow): ExternalIdentity {
  return {
    userId: row.userId,
    provider: row.provider,
    subject: row.subject,
    externalNumericId: row.externalNumericId,
  };
}
