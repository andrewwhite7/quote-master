export const financingTerms = [12, 24, 36, 48, 60] as const
export type FinancingTerm = typeof financingTerms[number]

export interface FinancingSettings {
  showFinancing?: boolean
  financingTerm?: FinancingTerm
}

export function previewMonths(settings: FinancingSettings) {
  if (settings.showFinancing !== true) return undefined
  const term = settings.financingTerm
  return term && financingTerms.includes(term) ? term : 36
}
