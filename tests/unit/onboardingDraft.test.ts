import { describe, expect, it } from 'vitest'
import {
  draftFromHistoryState,
  emptyOnboardingDraft,
  onboardingHistoryState,
  readOnboardingDraft,
  writeOnboardingDraft,
} from '../../app/utils/onboardingDraft'

describe('onboarding Back/Forward draft (#610)', () => {
  it('round-trips trade and name through session storage and history state', () => {
    const mem = new Map<string, string>()
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v) },
    }
    const draft = { ...emptyOnboardingDraft(), step: 1, trade: 'other' as const, name: 'Oak Home Co', phone: '555-0100' }
    writeOnboardingDraft(draft, storage)
    expect(readOnboardingDraft(storage)).toEqual(draft)
    expect(draftFromHistoryState(onboardingHistoryState(draft))).toEqual(draft)
  })

  it('ignores a broken draft instead of throwing', () => {
    expect(readOnboardingDraft({ getItem: () => '{nope' })).toBeNull()
    expect(draftFromHistoryState(null)).toBeNull()
  })
})
