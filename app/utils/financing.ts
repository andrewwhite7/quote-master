export const financingTerms = [12, 24, 36, 48, 60] as const
export type FinancingTerm = typeof financingTerms[number]

/** Wisetack's published representative example rate. Offers range from 0% to 35.9% APR. */
export const DEFAULT_FINANCING_APR = 9.9
export const MIN_FINANCING_APR = 0
export const MAX_FINANCING_APR = 35.9

export interface FinancingSettings {
  showFinancing?: boolean
  financingTerm?: FinancingTerm
  /** Representative APR as a percentage, e.g. 9.9. Missing or 0 keeps total ÷ months. */
  financingApr?: number
  /** Optional high end of an APR range. When set above financingApr, the monthly figure uses the lowest rate. */
  financingAprMax?: number
  /**
   * Optional company financing pre-qualification / application link.
   * Empty or missing hides the customer Apply button. Must be https://.
   */
  financingApplicationUrl?: string
}

export const FINANCING_APPLICATION_URL_MAX = 2000
export const FINANCING_APPLICATION_URL_HINT = 'Enter a financing application link that starts with https://'

export interface FinancingPreviewTerms {
  months: FinancingTerm
  apr: number
  aprMax?: number
}

export function previewMonths(settings: FinancingSettings) {
  if (settings.showFinancing !== true) return undefined
  const term = settings.financingTerm
  return term && financingTerms.includes(term) ? term : 36
}

/** Clamp a stored APR into Wisetack's published 0%–35.9% band. Invalid values become 0. */
export function clampApr(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(MAX_FINANCING_APR, Math.round(n * 10) / 10)
}

export function previewApr(settings: FinancingSettings): number {
  return clampApr(settings.financingApr)
}

export function previewAprMax(settings: FinancingSettings): number | undefined {
  if (settings.financingAprMax == null) return undefined
  const max = clampApr(settings.financingAprMax)
  const min = previewApr(settings)
  return max > min ? max : undefined
}

export function previewFinancing(settings: FinancingSettings): FinancingPreviewTerms | undefined {
  const months = previewMonths(settings)
  if (!months) return undefined
  const apr = previewApr(settings)
  const aprMax = previewAprMax(settings)
  return aprMax != null ? { months, apr, aprMax } : { months, apr }
}

/**
 * Empty is allowed and clears the saved link. A non-empty value must be a
 * well-formed https:// URL with a hostname. http://, javascript:, data:,
 * and malformed values are rejected.
 */
export function financingApplicationUrlProblem(value: unknown): string | null {
  if (value == null) return null
  if (typeof value !== 'string') return FINANCING_APPLICATION_URL_HINT
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > FINANCING_APPLICATION_URL_MAX) {
    return `Keep the financing application link under ${FINANCING_APPLICATION_URL_MAX} characters`
  }
  if (!/^https:\/\//i.test(trimmed) || /\s/.test(trimmed)) return FINANCING_APPLICATION_URL_HINT
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return FINANCING_APPLICATION_URL_HINT
  }
  if (parsed.protocol !== 'https:') return FINANCING_APPLICATION_URL_HINT
  if (!parsed.hostname) return FINANCING_APPLICATION_URL_HINT
  return null
}

/** Trimmed https URL, or '' when missing, empty, or invalid. */
export function normalizeFinancingApplicationUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return financingApplicationUrlProblem(trimmed) ? '' : trimmed
}

/** Customer Apply link: financing must be on and the saved URL must be https://. */
export function financingApplyHref(settings: FinancingSettings): string {
  if (settings.showFinancing !== true) return ''
  return normalizeFinancingApplicationUrl(settings.financingApplicationUrl)
}

/** True when the Apply button should render for this quote or option set. */
export function showFinancingApplyCta(opts: {
  href?: unknown
  totals?: Array<number | null | undefined>
}): boolean {
  const href = normalizeFinancingApplicationUrl(opts.href)
  if (!href) return false
  const totals = Array.isArray(opts.totals) ? opts.totals : []
  return totals.some((total) => typeof total === 'number' && Number.isFinite(total) && total > 0)
}

/** Fields written onto a shared quote so Present, /view, and the customer link can render the estimate. */
export function financingPreviewFields(settings: FinancingSettings): {
  previewMonths?: FinancingTerm
  previewApr?: number
  previewAprMax?: number
  financingApplicationUrl?: string
} {
  const preview = previewFinancing(settings)
  if (!preview) return {}
  const applyUrl = financingApplyHref(settings)
  return {
    previewMonths: preview.months,
    previewApr: preview.apr,
    ...(preview.aprMax != null ? { previewAprMax: preview.aprMax } : {}),
    ...(applyUrl ? { financingApplicationUrl: applyUrl } : {}),
  }
}

export function financingFromQuote(quote: {
  previewMonths?: FinancingTerm
  previewApr?: number
  previewAprMax?: number
} | null | undefined): FinancingPreviewTerms | undefined {
  const months = quote?.previewMonths
  if (!months || !financingTerms.includes(months)) return undefined
  const apr = clampApr(quote?.previewApr)
  const max = quote?.previewAprMax == null ? undefined : clampApr(quote.previewAprMax)
  return max != null && max > apr ? { months, apr, aprMax: max } : { months, apr }
}

/**
 * Standard amortizing payment. `apr` is a percentage. When apr is 0 (or unset),
 * this is total ÷ months so a 0% estimate stays interest-free.
 */
export function monthlyPayment(total: number, termMonths: number, apr = 0): number {
  const principal = Number(total)
  const n = Number(termMonths)
  if (!Number.isFinite(principal) || principal <= 0 || !Number.isFinite(n) || n <= 0) return 0
  const rate = clampApr(apr)
  if (rate === 0) return principal / n
  const r = rate / 100 / 12
  const growth = (1 + r) ** n
  return principal * (r * growth) / (growth - 1)
}

export function roundedMonthlyPayment(total: number, termMonths: number, apr = 0): number {
  return Math.round(monthlyPayment(total, termMonths, apr))
}

export function formatApr(apr: number): string {
  const n = clampApr(apr)
  return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

export function formatAprLabel(apr: number, aprMax?: number): string {
  if (aprMax != null && aprMax > apr) return `${formatApr(apr)}%–${formatApr(aprMax)}% APR`
  return `${formatApr(apr)}% APR`
}

export function formatFinancingLine(total: number, terms: FinancingPreviewTerms): string {
  const payment = roundedMonthlyPayment(total, terms.months, terms.apr)
  if (!(payment > 0)) return ''
  const amount = payment.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })
  const prefix = terms.aprMax != null ? 'from ~' : '~'
  return `${prefix}${amount}/mo · ${terms.months} mo at ${formatAprLabel(terms.apr, terms.aprMax)}`
}

export function formatFinancingNote(terms: FinancingPreviewTerms): string {
  if (terms.aprMax != null) {
    return `Estimate based on ${terms.months} months at ${formatApr(terms.apr)}%–${formatApr(terms.aprMax)}% APR, using the lowest rate. Actual terms set by the financing provider after approval.`
  }
  return `Estimate based on ${terms.months} months at ${formatApr(terms.apr)}% APR. Actual terms set by the financing provider after approval.`
}
