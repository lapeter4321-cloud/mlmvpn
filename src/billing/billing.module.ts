import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { ReferralsModule } from '../referrals/referrals.module.js';
import { UsersModule } from '../users/users.module.js';
import { BillingAdjustmentService } from './billing-adjustment.service.js';
import { BillingPaymentsController } from './billing-payments.controller.js';
import { BillingPolicy } from './billing.policy.js';
import { PaymentInitiationService } from './payment-initiation.service.js';
import { PaymentRateLimiterService } from './payment-rate-limiter.service.js';
import { BillingPaymentCommandRepository } from './payment-command.repository.js';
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
  imports: [DatabaseModule, ReferralsModule, LavaModule, UsersModule],
  controllers: [LavaWebhookController, BillingPaymentsController],
  providers: [
    BillingPolicy,
    BillingPaymentCommandRepository,
    PaymentRateLimiterService,
    PaymentInitiationService,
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
    PaymentInitiationService,
  ],
})
export class BillingModule {}
