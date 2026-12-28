import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { ReferralsModule } from '../referrals/referrals.module.js';
import { UsersModule } from '../users/users.module.js';
import {
  AuthController,
  MagicLinkController,
  MeController,
  OidcController,
} from './auth.controller.js';
import { DrizzleAuthenticationStore } from './drizzle-authentication.store.js';
import { AccountDeletionService } from './account-deletion.service.js';
import { BillingModule } from '../billing/billing.module.js';
import { AuthRateLimitModule } from './auth-rate-limit.module.js';
import { MagicLinkMailer } from './magic-link.handler.js';
import { OidcAccountLinker } from './oidc-account.linker.js';
import { SessionAuth } from './session-auth.provider.js';
import { UserPolicy } from './user.policy.js';

@Module({
  imports: [
    DatabaseModule,
    UsersModule,
    AuthRateLimitModule,
    ReferralsModule,
    BillingModule,
  ],
  controllers: [
    MagicLinkController,
    OidcController,
    AuthController,
    MeController,
  ],
  providers: [
    SessionAuth,
    AccountDeletionService,
    MagicLinkMailer,
    OidcAccountLinker,
    DrizzleAuthenticationStore,
    UserPolicy,
  ],
})
export class AuthModule {}
