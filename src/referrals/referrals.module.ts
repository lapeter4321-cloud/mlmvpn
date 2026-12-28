import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { FUNDING_FACT_PORT } from './funding-fact.port.js';
import { NoPaidFundingFactPort } from './no-paid-funding-fact.port.js';
import { PendingReferralService } from './pending-referral.service.js';
import { QualificationEngine } from './qualification.engine.js';
import { ReferralLinkService } from './referral-links.service.js';
import { ReferralLinksController } from './referral-links.controller.js';
import { ReferralPolicy } from './referral.policy.js';
import { ReferralRepository } from './referrals.repository.js';
import { ReferralService } from './referrals.service.js';

@Module({
  imports: [DatabaseModule],
  controllers: [ReferralLinksController],
  providers: [
    ReferralRepository,
    QualificationEngine,
    {
      provide: FUNDING_FACT_PORT,
      useClass: NoPaidFundingFactPort,
    },
    ReferralService,
    ReferralLinkService,
    PendingReferralService,
    ReferralPolicy,
  ],
  exports: [
    ReferralRepository,
    QualificationEngine,
    ReferralService,
    ReferralLinkService,
    PendingReferralService,
  ],
})
export class ReferralsModule {}
