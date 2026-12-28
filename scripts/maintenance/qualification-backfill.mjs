import 'reflect-metadata';
import process from 'node:process';
import { NestFactory } from '@nestjs/core';
import { ReferralsModule } from '../../dist/referrals/referrals.module.js';
import { ReferralService } from '../../dist/referrals/referrals.service.js';

const app = await NestFactory.createApplicationContext(ReferralsModule, {
  logger: ['error', 'warn'],
});
try {
  const processed = await app.get(ReferralService).backfillQualifications();
  process.stdout.write(
    `Qualification backfill processed ${processed} active accounts\n`,
  );
} finally {
  await app.close();
}
process.exitCode = 0;
