import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { BillingWorkerService } from '../billing/billing-worker.service.js';
import { LavaReconciliationService } from '../billing/lava-reconciliation.service.js';
import { LavaWebhookProcessor } from '../billing/lava-webhook-processor.js';
import { LavaModule } from '../billing/lava/lava.module.js';
import { DatabaseModule } from '../db/database.module.js';
import { ReferralsModule } from '../referrals/referrals.module.js';
import { WorkerService } from './worker.service.js';

@Module({
  imports: [
    DatabaseModule,
    BillingModule,
    LavaModule,
    ReferralsModule,
  ],
  providers: [
    WorkerService,
    BillingWorkerService,
    LavaWebhookProcessor,
    LavaReconciliationService,
  ],
})
export class WorkerModule {}
