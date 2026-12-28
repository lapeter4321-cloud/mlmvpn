import { BadRequestException } from '@nestjs/common';

/**
 * Lava Public API amounts are in major currency units; the ledger stores
 * amount_minor for all supported currencies (RUB/USD/EUR have two minor
 * digits). Conversion stays in the billing use case, never in the HTTP client.
 */
export function toMinorUnits(amount: number, field = 'amount'): number {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
    throw new BadRequestException(`${field} must be a finite non-negative amount`);
  }
  const minor = Math.round(amount * 100);
  if (!Number.isSafeInteger(minor)) {
    throw new BadRequestException(`${field} is outside the supported range`);
  }
  return minor;
}

export function toMajorUnits(amountMinor: number): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new BadRequestException(
      'amountMinor must be a non-negative integer',
    );
  }
  return amountMinor / 100;
}
