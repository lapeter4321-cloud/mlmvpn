import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  MagicLinkHandler,
  type MagicLink,
} from '@nestjs/authentication';
import { UsersRepository } from '../users/users.repository.js';
import { normalizeLoginEmail } from '../users/user.js';

/**
 * Spike-only delivery seam. M0-05 replaces it with @nestjs/mail/Resend; tests
 * read the captured link and code from this sink.
 */
@Injectable()
export class AuthMailSink {
  readonly messages: MagicLink[] = [];

  record(link: MagicLink): void {
    this.messages.push(link);
  }
}

@Injectable()
export class MagicLinkMailer extends MagicLinkHandler {
  constructor(
    private readonly users: UsersRepository,
    private readonly sink: AuthMailSink,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('magicLink', this);
  }

  send(link: MagicLink): void {
    this.sink.record(link);
  }

  async resolveUser(email: string) {
    const normalized = normalizeLoginEmail(email);
    const existing = await this.users.findByVerifiedLoginEmail(normalized);
    if (existing) {
      if (existing.status !== 'active' || !existing.verifiedLoginEmail) {
        return null;
      }
      return { id: existing.id, email: existing.verifiedLoginEmail };
    }

    const created = await this.users.createEmailUser(normalized);
    if (!created.verifiedLoginEmail) {
      return null;
    }
    return { id: created.id, email: created.verifiedLoginEmail };
  }
}
