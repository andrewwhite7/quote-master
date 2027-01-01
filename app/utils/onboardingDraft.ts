// Keep the trade step's answers across browser Back/Forward. The wizard used
// to keep step, trade, and name only in memory, so Back left onboarding and
// Forward remounted Welcome with empty fields.

import { isTrade, type Trade } from './trade'

export const ONBOARDING_DRAFT_KEY = 'qm.onboardingDraft'

export interface OnboardingDraft {
  step: number
  trade: Trade | ''
  name: string
  phone: string
  email: string
  serviceArea: string
}

export function emptyOnboardingDraft(): OnboardingDraft {
  return { step: 0, trade: '', name: '', phone: '', email: '', serviceArea: '' }
}

export function readOnboardingDraft(storage: Pick<Storage, 'getItem'> | null = typeof sessionStorage === 'undefined' ? null : sessionStorage): OnboardingDraft | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(ONBOARDING_DRAFT_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<OnboardingDraft>
    const trade = parsed.trade === '' || isTrade(parsed.trade) ? (parsed.trade ?? '') : ''
    const step = Number(parsed.step)
    return {
      step: Number.isFinite(step) ? Math.max(0, Math.min(4, Math.round(step))) : 0,
      trade,
      name: String(parsed.name ?? ''),
      phone: String(parsed.phone ?? ''),
      email: String(parsed.email ?? ''),
      serviceArea: String(parsed.serviceArea ?? ''),
    }
  } catch {
    return null
  }
}

export function writeOnboardingDraft(draft: OnboardingDraft, storage: Pick<Storage, 'setItem'> | null = typeof sessionStorage === 'undefined' ? null : sessionStorage): void {
  if (!storage) return
  try {
    storage.setItem(ONBOARDING_DRAFT_KEY, JSON.stringify(draft))
  } catch {
    // Private mode: history.state still carries the same fields for this tab.
  }
}

export function clearOnboardingDraft(storage: Pick<Storage, 'removeItem'> | null = typeof sessionStorage === 'undefined' ? null : sessionStorage): void {
  if (!storage) return
  try {
    storage.removeItem(ONBOARDING_DRAFT_KEY)
  } catch { /* private mode */ }
}

export function onboardingHistoryState(draft: OnboardingDraft): { onboarding: OnboardingDraft } {
  return { onboarding: draft }
}

export function draftFromHistoryState(state: unknown): OnboardingDraft | null {
  if (!state || typeof state !== 'object') return null
  const row = (state as { onboarding?: Partial<OnboardingDraft> }).onboarding
  if (!row) return null
  return readOnboardingDraft({
    getItem: () => JSON.stringify(row),
  })
}
