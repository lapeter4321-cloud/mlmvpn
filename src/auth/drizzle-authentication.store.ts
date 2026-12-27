import { Injectable } from '@nestjs/common';
import {
  AuthenticationStorage,
  type MagicLinkCodeRecord,
  type MagicLinkCodeStore,
  type MagicLinkRecord,
  type MagicLinkStore,
  type OidcStateStore,
  type OidcTransaction,
  type SessionRecord,
  type SessionStore,
} from '@nestjs/authentication';
import { desc, eq, lte, sql } from 'drizzle-orm';
import { DatabaseService } from '../db/database.service.js';
import {
  magicLinkCodes,
  magicLinks,
  oidcLogins,
  sessions,
} from './schema.js';

/**
 * Authentication state for the M0-04 spike. Only the contracts used by the
 * session, magic-link + code, and Telegram OIDC flows are registered.
 */
@Injectable()
export class DrizzleAuthenticationStore
  implements SessionStore, MagicLinkStore, MagicLinkCodeStore, OidcStateStore
{
  protected readonly maxPending: number = 100_000;

  constructor(
    private readonly database: DatabaseService,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({
      sessions: this,
      magicLinks: this,
      magicLinkCodes: this,
      oidcStates: this,
    });
  }

  private get db() {
    return this.database.db;
  }

  async getSession(id: string): Promise<SessionRecord | undefined> {
    const [row] = await this.db.select().from(sessions).where(eq(sessions.id, id));
    return row ? withoutNulls(row) : undefined;
  }

  async createSession(record: SessionRecord): Promise<void> {
    const { extra: _extra, ...row } = record;
    void _extra;
    await this.db.insert(sessions).values(row);
    await this.db.delete(sessions).where(lte(sessions.expiresAt, record.createdAt));
  }

  async touchSession(id: string, lastActiveAt: Date): Promise<void> {
    await this.db
      .update(sessions)
      .set({ lastActiveAt })
      .where(
        sql`${sessions.id} = ${id} and ${sessions.lastActiveAt} < ${lastActiveAt}`,
      );
  }

  async deleteSession(id: string): Promise<boolean> {
    const deleted = await this.db
      .delete(sessions)
      .where(eq(sessions.id, id))
      .returning({ id: sessions.id });
    return deleted.length > 0;
  }

  async listUserSessions(userId: string): Promise<SessionRecord[]> {
    const rows = await this.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, userId));
    return rows.map(withoutNulls);
  }

  async deleteUserSessions(userId: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.userId, userId));
  }

  async saveMagicLink(record: MagicLinkRecord): Promise<void> {
    await this.db.insert(magicLinks).values(record);
    await this.trim(magicLinks, record.createdAt);
  }

  async consumeMagicLink(id: string): Promise<MagicLinkRecord | undefined> {
    const [row] = await this.db
      .delete(magicLinks)
      .where(eq(magicLinks.id, id))
      .returning();
    return row ? withoutNulls(row) : undefined;
  }

  async saveMagicLinkCode(
    record: MagicLinkCodeRecord,
    maxPerEmail: number,
  ): Promise<boolean> {
    // Serialize the insert+count per email so parallel saves cannot all observe
    // a count below the cap. The advisory lock disappears with the transaction.
    return this.db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${record.email})::bigint)`,
      );
      await tx.insert(magicLinkCodes).values(record);
      await tx
        .delete(magicLinkCodes)
        .where(lte(magicLinkCodes.expiresAt, record.createdAt));
      const [row] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(magicLinkCodes)
        .where(eq(magicLinkCodes.email, record.email));
      const count = row?.count ?? 0;
      if (count > maxPerEmail) {
        await tx.delete(magicLinkCodes).where(eq(magicLinkCodes.id, record.id));
        return false;
      }
      const [cutoff] = await tx
        .select({ seq: magicLinkCodes.seq })
        .from(magicLinkCodes)
        .orderBy(desc(magicLinkCodes.seq))
        .limit(1)
        .offset(this.maxPending);
      if (cutoff) {
        await tx
          .delete(magicLinkCodes)
          .where(lte(magicLinkCodes.seq, cutoff.seq));
      }
      return true;
    });
  }

  async attemptMagicLinkCodes(key: string): Promise<MagicLinkCodeRecord[]> {
    const rows = await this.db
      .update(magicLinkCodes)
      .set({ attempts: sql`${magicLinkCodes.attempts} + 1` })
      .where(eq(magicLinkCodes.key, key))
      .returning({
        id: magicLinkCodes.id,
        key: magicLinkCodes.key,
        hash: magicLinkCodes.hash,
        linkId: magicLinkCodes.linkId,
        email: magicLinkCodes.email,
        attempts: magicLinkCodes.attempts,
        createdAt: magicLinkCodes.createdAt,
        expiresAt: magicLinkCodes.expiresAt,
      });
    return rows.map(withoutNulls);
  }

  async deleteMagicLinkCode(id: string): Promise<void> {
    await this.db.delete(magicLinkCodes).where(eq(magicLinkCodes.id, id));
  }

  async saveOidcState(transaction: OidcTransaction): Promise<void> {
    const { link, ...login } = transaction;
    await this.db.insert(oidcLogins).values({
      ...login,
      linkUserId: link?.userId ?? null,
      linkSessionId: link?.sessionId ?? null,
    });
    await this.trim(oidcLogins, login.createdAt);
  }

  async consumeOidcState(state: string): Promise<OidcTransaction | undefined> {
    const [row] = await this.db
      .delete(oidcLogins)
      .where(eq(oidcLogins.state, state))
      .returning();
    if (!row) {
      return undefined;
    }
    const { linkUserId, linkSessionId, ...login } = withoutNulls(row);
    return linkUserId && linkSessionId
      ? { ...login, link: { userId: linkUserId, sessionId: linkSessionId } }
      : login;
  }

  /** Deletes expired pending entries and keeps the table under maxPending. */
  private async trim(
    table: typeof magicLinks | typeof oidcLogins,
    now: Date,
  ): Promise<void> {
    await this.db.delete(table).where(lte(table.expiresAt, now));
    const [cutoff] = await this.db
      .select({ expiresAt: table.expiresAt })
      .from(table)
      .orderBy(desc(table.expiresAt))
      .limit(1)
      .offset(this.maxPending);
    if (cutoff) {
      await this.db.delete(table).where(lte(table.expiresAt, cutoff.expiresAt));
    }
  }
}

type WithoutNulls<T> = { [K in keyof T as null extends T[K] ? never : K]: T[K] } & {
  [K in keyof T as null extends T[K] ? K : never]?: Exclude<T[K], null>;
};

function withoutNulls<T extends object>(row: T): WithoutNulls<T> {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== null),
  ) as WithoutNulls<T>;
}
