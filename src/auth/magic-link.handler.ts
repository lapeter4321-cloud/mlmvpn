import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  MagicLinkHandler,
  type MagicLink,
} from '@nestjs/authentication';
import { html, Mailer } from '@nestjs/mail';
import { PendingReferralService } from '../referrals/pending-referral.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { normalizeLoginEmail } from '../users/user.js';
import { currentMagicLinkReferralHandle } from './magic-link-referral.js';

/**
 * Production delivery of magic links. The raw token stays out of the outbox
 * (DEC-0027); Mailer handles retries and Resend idempotency.
 */
@Injectable()
export class MagicLinkMailer extends MagicLinkHandler {
  constructor(
    private readonly users: UsersRepository,
    private readonly mailer: Mailer,
    private readonly pendingReferrals: PendingReferralService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('magicLink', this);
  }

  async send(link: MagicLink): Promise<void> {
    const text = [
      'Sign in to mlmvpn:',
      '',
      link.url,
      ...(link.code ? ['', `Code: ${link.code}`] : []),
      '',
      'The link and code are single-use. If you did not request this, ignore this email.',
    ].join('\n');
    const body = html`<p>Sign in to mlmvpn:</p>
<p><a href="${link.url}">Open sign-in link</a></p>
${link.code ? html`<p>Code: <strong>${link.code}</strong></p>` : ''}
<p>The link and code are single-use. If you did not request this, ignore this email.</p>`;

    await this.mailer.send({
      to: link.email,
      subject: 'Sign in to mlmvpn',
      html: body,
      text,
      idempotencyKey: createHash('sha256').update(link.url).digest('hex'),
    });
  }

  async resolveUser(email: string) {
    const normalized = normalizeLoginEmail(email);
    const handle = currentMagicLinkReferralHandle();
    const existing = await this.users.findByVerifiedLoginEmail(normalized);
    if (existing) {
      if (handle) {
        await this.pendingReferrals.clearForMagicLink(handle);
      }
      if (existing.status !== 'active' || !existing.verifiedLoginEmail) {
        return null;
      }
      return { id: existing.id, email: existing.verifiedLoginEmail };
    }

    const created = await this.users.createEmailUser(normalized);
    if (!created.verifiedLoginEmail) {
      if (handle) {
        await this.pendingReferrals.clearForMagicLink(handle);
      }
      return null;
    }
    if (handle) {
      await this.pendingReferrals.attachForNewMagicLink(handle, created.id);
    }
    return { id: created.id, email: created.verifiedLoginEmail };
  }
}
