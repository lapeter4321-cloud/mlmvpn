import { ForbiddenException, Injectable } from '@nestjs/common';
import {
  AuthenticationRegistry,
  OidcAccountResolver,
  type OAuthTokens,
  type OidcProfile,
  type OidcResolveContext,
} from '@nestjs/authentication';
import { UsersRepository } from '../users/users.repository.js';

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

    const user = context.linkTo
      ? await this.users.linkTelegramIdentity(
          context.linkTo.id,
          profile.subject,
          telegramUserId,
        )
      : await this.users.findOrCreateTelegramUser(
          profile.subject,
          telegramUserId,
        );

    // A deleted Telegram account is terminal: its identity stays attached to
    // the deleted row, so it must not sign in and must not create a second row.
    return user.status === 'active' ? user : null;
  }
}
