import 'reflect-metadata';
import process from 'node:process';
import { NestFactory } from '@nestjs/core';
import { ReferralsModule } from './referrals.module.js';
import { ReferralService } from './referrals.service.js';

async function main(): Promise<void> {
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
}

await main();
process.exitCode = 0;
