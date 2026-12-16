/** Shown under the switch while this device cannot reach the server (#405). */
export const TECH_CLAIM_OFFLINE_HINT = 'Connect to change this'

/** Toast when set_tech_claim_enabled does not stick. */
export const TECH_CLAIM_SAVE_ERROR = 'Couldn’t save that. Try again.'

/** Offline when the browser says so, or when sync has already painted Offline. */
export function techClaimIsOffline(browserOnline: boolean, syncState: string): boolean {
  return browserOnline === false || syncState === 'offline'
}

export function techClaimSwitchDisabled(offline: boolean, busy: boolean): boolean {
  return offline || busy
}

export interface TechClaimSettlement {
  /** Switch position. Unchanged when the RPC failed. */
  on: boolean
  /** Empty until the RPC succeeds. */
  success: string
  /** Empty when the RPC succeeded. */
  error: string
}

/**
 * Apply the outcome of set_tech_claim_enabled. The switch moves, and the
 * success line is set, only after a resolved call with no error.
 */
export function settleTechClaim(previous: boolean, requested: boolean, failed: boolean): TechClaimSettlement {
  if (failed) return { on: previous, success: '', error: TECH_CLAIM_SAVE_ERROR }
  return {
    on: requested,
    success: requested ? 'Techs can pick up open jobs.' : 'Techs can’t pick up open jobs.',
    error: '',
  }
}
