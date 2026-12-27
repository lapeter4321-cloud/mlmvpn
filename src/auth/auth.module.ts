import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { UsersModule } from '../users/users.module.js';
import {
  AuthController,
  MagicLinkController,
  MeController,
  OidcController,
} from './auth.controller.js';
import { DrizzleAuthenticationStore } from './drizzle-authentication.store.js';
import { AuthMailSink, MagicLinkMailer } from './magic-link.handler.js';
import { OidcAccountLinker } from './oidc-account.linker.js';
import { SessionAuth } from './session-auth.provider.js';
import { UserPolicy } from './user.policy.js';

@Module({
  imports: [DatabaseModule, UsersModule],
  controllers: [
    MagicLinkController,
    OidcController,
    AuthController,
    MeController,
  ],
  providers: [
    SessionAuth,
    AuthMailSink,
    MagicLinkMailer,
    OidcAccountLinker,
    DrizzleAuthenticationStore,
    UserPolicy,
  ],
  exports: [AuthMailSink],
})
export class AuthModule {}
