/** Missing relation only. Message text is not a reason to skip a money test. */
export function isMissingBillingTable(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205'
}

export function billingTableRequired(): boolean {
  return process.env.BILLING_TABLE_REQUIRED === '1'
}

export function missingBillingTableMessage(): string {
  return 'company_billing is required (BILLING_TABLE_REQUIRED=1) but the table is missing. Apply supabase/migrations/20261212120000_company_billing.sql on the dev project.'
}
