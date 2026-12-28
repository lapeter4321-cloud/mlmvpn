import 'reflect-metadata';
import { describe, expect, test } from '@jest/globals';
import { ReferralRepository } from '../../dist/referrals/referrals.repository.js';
import { ReferralsModule } from '../../dist/referrals/referrals.module.js';
import { ReferralService } from '../../dist/referrals/referrals.service.js';

describe('referrals module boundary', () => {
  test('exports services but not the low-level write repository', () => {
    const exports = Reflect.getMetadata('exports', ReferralsModule) ?? [];
    expect(exports).toContain(ReferralService);
    expect(exports).not.toContain(ReferralRepository);
  });
});
