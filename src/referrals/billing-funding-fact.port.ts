import { Injectable } from '@nestjs/common';
import { and, eq, gt, lte } from 'drizzle-orm';
import { billingPaidPeriods } from '../billing/schema.js';
import { DatabaseService } from '../db/database.service.js';
import type { FundingFactPort } from './funding-fact.port.js';

/**
 * Real FundingFactPort: an account has a paid-period basis only while an
 * active, non-cancelled period covers the evaluated instant in the half-open
 * interval [startAt, endAt).
 */
@Injectable()
export class BillingFundingFactPort implements FundingFactPort {
  constructor(private readonly database: DatabaseService) {}

  async hasActivePaidPeriod(accountId: string, at: Date): Promise<boolean> {
    const [row] = await this.database.db
      .select({ id: billingPaidPeriods.id })
      .from(billingPaidPeriods)
      .where(
        and(
          eq(billingPaidPeriods.accountId, accountId),
          eq(billingPaidPeriods.status, 'active'),
          lte(billingPaidPeriods.startAt, at),
          gt(billingPaidPeriods.endAt, at),
        ),
      )
      .limit(1);
    return Boolean(row);
  }
}
