import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { ReferralLinkService } from './referral-links.service.js';
import { ReferralLinksController } from './referral-links.controller.js';
import { ReferralPolicy } from './referral.policy.js';
import { ReferralRepository } from './referrals.repository.js';

@Module({
  imports: [DatabaseModule],
  controllers: [ReferralLinksController],
  providers: [ReferralRepository, ReferralLinkService, ReferralPolicy],
  exports: [ReferralRepository, ReferralLinkService],
})
export class ReferralsModule {}
