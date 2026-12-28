import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { BillingRepository } from './billing.repository.js';
import { LavaWebhookController } from './lava-webhook.controller.js';
import { LavaSignatureVerifier } from './lava-webhook-signature.js';
import { LavaWebhookService } from './lava-webhook.service.js';
import { PaidPeriodService } from './paid-period.service.js';
import { WebhookEventsRepository } from './webhook-events.repository.js';

@Module({
  imports: [DatabaseModule],
  controllers: [LavaWebhookController],
  providers: [
    BillingRepository,
    WebhookEventsRepository,
    LavaSignatureVerifier,
    LavaWebhookService,
    PaidPeriodService,
  ],
  exports: [BillingRepository, PaidPeriodService],
})
export class BillingModule {}
