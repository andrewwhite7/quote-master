import { describe, expect, it } from 'vitest'
import {
  TECH_CLAIM_OFFLINE_HINT,
  TECH_CLAIM_SAVE_ERROR,
  settleTechClaim,
  techClaimIsOffline,
  techClaimSwitchDisabled,
} from '../../app/utils/techClaimSetting'

describe('tech claim switch', () => {
  it('stays disabled while offline', () => {
    expect(techClaimIsOffline(false, 'idle')).toBe(true)
    expect(techClaimIsOffline(true, 'offline')).toBe(true)
    expect(techClaimIsOffline(true, 'idle')).toBe(false)
    expect(techClaimIsOffline(true, 'syncing')).toBe(false)
    expect(techClaimSwitchDisabled(true, false)).toBe(true)
    expect(techClaimSwitchDisabled(false, true)).toBe(true)
    expect(techClaimSwitchDisabled(false, false)).toBe(false)
    expect(TECH_CLAIM_OFFLINE_HINT).toBe('Connect to change this')
  })

  it('reverts and withholds success until the RPC resolves', () => {
    expect(settleTechClaim(false, true, true)).toEqual({ on: false, success: '', error: TECH_CLAIM_SAVE_ERROR })
    expect(settleTechClaim(true, false, true)).toEqual({ on: true, success: '', error: TECH_CLAIM_SAVE_ERROR })
    expect(TECH_CLAIM_SAVE_ERROR).toBe('Couldn’t save that. Try again.')
    const turnedOn = settleTechClaim(false, true, false)
    expect(turnedOn).toEqual({ on: true, success: 'Techs can pick up open jobs.', error: '' })
    expect(settleTechClaim(true, false, false)).toEqual({ on: false, success: 'Techs can’t pick up open jobs.', error: '' })
  })
})
