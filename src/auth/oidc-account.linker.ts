import { ForbiddenException, Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  OidcAccountResolver,
  type OAuthTokens,
  type OidcProfile,
  type OidcResolveContext,
} from '@nestjs/authentication';
import { PendingReferralService } from '../referrals/pending-referral.service.js';
import { UsersRepository } from '../users/users.repository.js';
import { currentOidcReferralState } from './oidc-referral.context.js';

/**
 * Telegram numeric user id is a separate claim from the OIDC subject. M0-04
 * requires it to be stored separately and does not accept a profile without it.
 */
export function requireTelegramUserId(profile: OidcProfile): number {
  const raw = profile.claims.id;
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === 'string' && /^[1-9][0-9]{0,15}$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isSafeInteger(parsed)) {
      return parsed;
    }
  }
  throw new ForbiddenException('Telegram OIDC profile has no numeric user id');
}

@Injectable()
export class OidcAccountLinker extends OidcAccountResolver {
  constructor(
    private readonly users: UsersRepository,
    private readonly pendingReferrals: PendingReferralService,
    registry: AuthenticationRegistry,
  ) {
    super();
    registry.registerHandler('oidc', this);
  }

  /**
   * Telegram-only sign-in creates a new account without email. It never merges
   * by email; attaching an identity to an existing account happens only through
   * the explicit OIDC link flow (`linkTo`).
   */
  async resolveUser(
    profile: OidcProfile,
    _tokens: OAuthTokens,
    context: OidcResolveContext,
  ) {
    if (profile.provider !== 'telegram') {
      throw new ForbiddenException('Only Telegram OIDC is configured for this spike');
    }
    const telegramUserId = requireTelegramUserId(profile);
    const state = currentOidcReferralState();

    if (context.linkTo) {
      const linked = await this.users.linkTelegramIdentity(
        context.linkTo.id,
        profile.subject,
        telegramUserId,
      );
      return linked.status === 'active' ? linked : null;
    }

    const hadIdentity = await this.users.findIdentity('telegram', profile.subject);
    const user = await this.users.findOrCreateTelegramUser(
      profile.subject,
      telegramUserId,
    );

    if (user.status !== 'active') {
      if (state) {
        await this.pendingReferrals.clearForOidc(state);
      }
      return null;
    }
    if (state) {
      if (hadIdentity) {
        await this.pendingReferrals.clearForOidc(state);
      } else {
        await this.pendingReferrals.attachForNewOidc(state, user.id);
      }
    }
    return user;
  }
}
