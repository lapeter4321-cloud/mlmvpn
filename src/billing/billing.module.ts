import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { ReferralsModule } from '../referrals/referrals.module.js';
import { BillingAdjustmentService } from './billing-adjustment.service.js';
import { BillingRepository } from './billing.repository.js';
import { IntegrationIncidentService } from './integration-incident.service.js';
import { LavaModule } from './lava/lava.module.js';
import { LavaSubscriptionCancellationService } from './lava-subscription-cancellation.service.js';
import { LavaWebhookController } from './lava-webhook.controller.js';
import { LavaSignatureVerifier } from './lava-webhook-signature.js';
import { LavaWebhookService } from './lava-webhook.service.js';
import { PaidPeriodService } from './paid-period.service.js';
import { WebhookEventsRepository } from './webhook-events.repository.js';

@Module({
  imports: [DatabaseModule, ReferralsModule, LavaModule],
  controllers: [LavaWebhookController],
  providers: [
    BillingRepository,
    BillingAdjustmentService,
    IntegrationIncidentService,
    LavaSubscriptionCancellationService,
    WebhookEventsRepository,
    LavaSignatureVerifier,
    LavaWebhookService,
    PaidPeriodService,
  ],
  exports: [
    BillingRepository,
    BillingAdjustmentService,
    IntegrationIncidentService,
    LavaSubscriptionCancellationService,
    PaidPeriodService,
  ],
})
export class BillingModule {}
