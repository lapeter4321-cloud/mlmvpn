import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { ReferralRepository } from './referrals.repository.js';

@Module({
  imports: [DatabaseModule],
  providers: [ReferralRepository],
  exports: [ReferralRepository],
})
export class ReferralsModule {}
