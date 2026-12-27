import { Module } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { AuthModule } from './auth.module.js';
import { authModuleOptions } from './auth.config.js';

/**
 * Standalone test application for the M0-04 auth spike. Production wiring
 * into AppModule (and its CSRF hook) belongs to M1 after the adoption decision.
 */
@Module({
  imports: [
    AuthenticationModule.forRootAsync({
      useFactory: authModuleOptions,
    }),
    AuthorizationModule.forRoot(),
    AuthModule,
  ],
})
export class AuthSpikeModule {}
