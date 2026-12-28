import { Module } from '@nestjs/common';
import { AuthenticationModule } from '@nestjs/authentication';
import { AuthorizationModule } from '@nestjs/authorization';
import { MailModule } from '@nestjs/mail';
import { TerminusModule } from '@nestjs/terminus';
import { AuthModule } from './auth/auth.module.js';
import { authModuleOptions, mailModuleOptions } from './auth/auth.config.js';
import { BillingModule } from './billing/billing.module.js';
import { DatabaseModule } from './db/database.module.js';
import { EchoController } from './echo/echo.controller.js';
import { HealthController } from './health/health.controller.js';
import { ProductionOutboxModule } from './reliability/production-outbox.module.js';

@Module({
  imports: [
    TerminusModule,
    DatabaseModule,
    AuthenticationModule.forRootAsync({ useFactory: authModuleOptions }),
    AuthorizationModule.forRoot(),
    MailModule.forRootAsync({ useFactory: mailModuleOptions }),
    ProductionOutboxModule,
    AuthModule,
    BillingModule,
  ],
  controllers: [EchoController, HealthController],
})
export class AppModule {}
