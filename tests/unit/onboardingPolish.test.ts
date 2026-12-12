import { describe, expect, it } from 'vitest'
import { DEFAULT_BRAND, SQUATCHFLOW_BRAND } from '../../app/utils/brand'
import { starterSettings } from '../../app/utils/starter'
import { deriveChecklist, checklistHideKey } from '../../app/utils/gettingStarted'
import { CONNECT_BUTTON, connectDone, parseConnectState } from '../../app/utils/stripeConnect'
import { connectReturnPath, isRemovedMember } from '../../server/utils/onboarding'

describe('default brand', () => {
  it('new companies start Evergreen; the global default stays navy', () => {
    expect(starterSettings().brand).toBe(SQUATCHFLOW_BRAND)
    expect(SQUATCHFLOW_BRAND).toBe('evergreen')
    expect(DEFAULT_BRAND).toBe('navy')
  })
})

describe('removed members', () => {
  const db = (rows: { active: boolean }[]) => ({ from: () => ({ select: () => ({ eq: async () => ({ data: rows }) }) }) })
  it('only inactive rows means removed', async () => {
    expect(await isRemovedMember(db([{ active: false }]), 'u')).toBe(true)
    expect(await isRemovedMember(db([{ active: false }, { active: false }]), 'u')).toBe(true)
  })
  it('no rows (new user) or any active row is not removed', async () => {
    expect(await isRemovedMember(db([]), 'u')).toBe(false)
    expect(await isRemovedMember(db([{ active: false }, { active: true }]), 'u')).toBe(false)
  })
})

describe('Stripe Connect', () => {
  it('return path comes from an allowlist, never a client URL', () => {
    expect(connectReturnPath('onboarding')).toBe('/onboarding?step=4')
    expect(connectReturnPath('settings')).toBe('/settings')
    expect(connectReturnPath('https://evil.example')).toBe('/settings')
    expect(connectReturnPath(undefined)).toBe('/settings')
  })
  it('states and labels', () => {
    expect(parseConnectState({ state: 'ready' })).toBe('ready')
    expect(parseConnectState('weird')).toBe('not_connected')
    expect(CONNECT_BUTTON.not_connected).toBe('Connect Stripe')
    expect(CONNECT_BUTTON.incomplete).toBe('Continue setup')
    expect(CONNECT_BUTTON.ready).toBe('Open Stripe Dashboard')
  })
  it('the checklist item is done only when ready', () => {
    const base = { settings: { onboardedAt: 'x', businessName: '', phone: '' }, catalog: [], quotes: [], manage: true, stripeConnect: true }
    const item = (stripeState?: Parameters<typeof connectDone>[0]) => deriveChecklist({ ...base, stripeState }).items.find((i) => i.key === 'stripe')!.done
    expect(item('incomplete')).toBe(false)
    expect(item('restricted')).toBe(false)
    expect(item('ready')).toBe(true)
  })
})

describe('checklist hide key', () => {
  it('is per user and company', () => {
    expect(checklistHideKey('u1', 'o1')).not.toBe(checklistHideKey('u2', 'o1'))
    expect(checklistHideKey('u1', 'o1')).not.toBe(checklistHideKey('u1', 'o2'))
  })
})
