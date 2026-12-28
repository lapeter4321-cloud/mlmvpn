import { Module } from '@nestjs/common';
import { DatabaseModule } from '../db/database.module.js';
import { BillingRepository } from './billing.repository.js';

@Module({
  imports: [DatabaseModule],
  providers: [BillingRepository],
  exports: [BillingRepository],
})
export class BillingModule {}
