/** Organization name of the QA company. Settings shows this; the sidebar must too. */
export const QA_SANDBOX_LABEL = 'QA Sandbox (test data)'

/**
 * Name in the sidebar. The QA sandbox's stored business name is the shorter
 * "QA Sandbox (test)", which disagreed with the organization name Settings
 * shows. For that company, both places use the organization name.
 */
export function companyLabel(orgName?: string, businessName?: string): string {
  const org = orgName?.trim() || ''
  const biz = businessName?.trim() || ''
  if (org === QA_SANDBOX_LABEL) return org
  return biz || org
}
