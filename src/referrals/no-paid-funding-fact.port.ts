import { Injectable } from '@nestjs/common';
import type { FundingFactPort } from './funding-fact.port.js';

/**
 * M2 default: there is no payment ledger yet, so no account has a paid
 * period. M3 replaces this provider with the real FundingFactPort.
 */
@Injectable()
export class NoPaidFundingFactPort implements FundingFactPort {
  async hasActivePaidPeriod(): Promise<boolean> {
    return false;
  }
}
