export const FUNDING_FACT_PORT = Symbol('FUNDING_FACT_PORT');

/**
 * Contract for the paid-period fact used by qualification. M2 supplies a
 * deterministic fixture in tests; M3 implements it from the payment ledger.
 */
export interface FundingFactPort {
  hasActivePaidPeriod(accountId: string, at: Date): Promise<boolean>;
}
