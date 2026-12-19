import { reactive } from 'vue'
import { clearBillingCache } from '~/composables/useCompanyBilling'
import { clearLocalOrgCaches } from '~/utils/accountCache'
import { isUnreachable, missingAuthResult } from '~/utils/boundedFetch'
import type { Settings } from '~/utils/types'

// Who is signed in and which company they work for.
//
// Cached in localStorage so the app opens offline (in a garage with no
// signal) with the last known membership. The Supabase session itself is
// kept by the Supabase client in cookies.

export type Role = 'owner' | 'admin' | 'tech'

export interface Membership {
  userId: string
  email: string
  orgId: string
  orgName: string
  role: Role
  displayName: string
  /** Company was created by self-serve onboarding: never gets the True Safe seed. */
  onboarded?: boolean
  /** Owner of a company whose setup wizard isn't finished. */
  wizardUnfinished?: boolean
  /**
   * This company's settings row, when the membership lookup just read it.
   * Missing means this object is a cache from before that field existed.
   * Null means the lookup ran and the company has no settings blob yet.
   */
  orgSettings?: Partial<Settings> | null
}

const CACHE = 'qm.membership'
export const NOT_ON_TEAM = 'This account is not on a team. Ask your admin to add you back.'

// True only while this device is calling signOut. SIGNED_OUT from a failed
// refresh is not this, and must not wipe unsynced data.
let userSigningOut = false
export function isUserSigningOut() {
  return userSigningOut
}

const session = reactive<{ ready: boolean, member: Membership | null, error: string, reachError: boolean }>({
  ready: false,
  member: null,
  error: '',
  // Supabase could not be reached and this device has no saved membership to open with.
  reachError: false,
})

export function useSession() {
  const supabase = useSupabaseClient()

  /** Load (or refresh) the signed-in user's membership. */
  async function load({ afterSignIn = false } = {}): Promise<Membership | null> {
    const cached = readCache()
    // A garage with no signal must open immediately, even if the auth token
    // expired while the phone was asleep. The cached membership is already
    // the offline authority (RLS still protects every request); the normal
    // refresh below runs as soon as there is a connection.
    if (!afterSignIn && typeof navigator !== 'undefined' && navigator.onLine === false && cached) {
      session.member = cached
      return cached
    }
    const { data: { session: s }, error: sessionError } = await supabase.auth.getSession()
    session.error = ''
    if (!s) {
      const missing = missingAuthResult(afterSignIn, !!cached, sessionError)
      if (missing.useCache && cached) {
        session.member = cached
        session.reachError = false
        return cached
      }
      session.member = null
      session.reachError = missing.reachError
      if (afterSignIn && !missing.reachError) session.error = 'Your session expired. Sign in again.'
      return null
    }
    let checkingRemoval = false
    try {
      const { data, error } = await supabase
        .from('members')
        .select('org_id, role, email, display_name, active, organizations(name, settings)')
        .eq('user_id', s.user.id)
        .eq('active', true)
        .order('created_at')
        .limit(1)
        .abortSignal(AbortSignal.timeout(5000))
      if (error) throw error
      const row = data?.[0] as unknown as { org_id: string, role: Role, email: string, display_name: string, organizations: { name: string, settings?: Partial<Settings> | null } } | undefined
      if (!row) {
        // Signed in but on no active team. A removed member (inactive row) gets a
        // message; anyone with no row at all goes to /onboarding.
        session.member = null
        // RLS hides inactive rows. Only offer setup after confirming there are none.
        checkingRemoval = true
        localStorage.removeItem(CACHE)
        const { removed } = await $fetch<{ removed: boolean }>('/api/onboarding/status', { headers: { Authorization: `Bearer ${s.access_token}` } })
        session.error = removed ? NOT_ON_TEAM : ''
        return null
      }
      const orgSettings = row.organizations?.settings
      const onboarded = !!orgSettings?.onboardedAt
      session.member = {
        userId: s.user.id,
        email: row.email || s.user.email || '',
        orgId: row.org_id,
        orgName: row.organizations?.name ?? '',
        role: row.role,
        displayName: row.display_name,
        onboarded,
        wizardUnfinished: onboarded && row.role === 'owner' && !orgSettings?.onboarding?.finished,
        orgSettings: orgSettings ?? null,
      }
      localStorage.setItem(CACHE, JSON.stringify(session.member))
      session.reachError = false
    } catch (err) {
      // A failed lookup is not evidence that the verified user needs a company.
      const network = isUnreachable(err)
      if (afterSignIn || checkingRemoval) {
        session.member = null
        session.reachError = network
        session.error = network ? '' : 'We couldn’t check your company. Check your connection and sign in again.'
        return null
      }
      // Offline or a network blip: fall back to the last known membership.
      session.member = cached?.userId === s.user.id ? cached : null
      session.reachError = !session.member && network
    }
    return session.member
  }

  async function signOut() {
    userSigningOut = true
    try {
      await supabase.auth.signOut()
    } finally {
      userSigningOut = false
      // The auth user may already be gone (account deletion). Still drop the
      // local session so the app doesn't keep treating them as signed in.
      localStorage.removeItem(CACHE)
      clearBillingCache()
      // Org caches such as qm.<org>.team hold names and emails. A failed
      // refresh never calls signOut, so those copies stay for offline use (#389).
      clearLocalOrgCaches()
      session.member = null
      session.reachError = false
    }
  }

  const can = {
    /** Pricebook, templates and company settings. */
    get manage() { return session.member?.role === 'owner' || session.member?.role === 'admin' },
    /** Company money: totals, invoices, reports. Techs don't see revenue. */
    get revenue() { return session.member?.role === 'owner' || session.member?.role === 'admin' },
    /**
     * Remove or lower something on a quote. Owners/admins always; a tech only
     * what they added themselves. Techs build scope up, never down.
     */
    reduce(x: { addedBy?: string }) { return this.manage || (!!x.addedBy && x.addedBy === session.member?.userId) },
  }

  return { session, load, signOut, can }
}

/** The membership this device last confirmed, if any. */
export function cachedMembership(): Membership | null {
  return readCache()
}

function readCache(): Membership | null {
  try {
    return JSON.parse(localStorage.getItem(CACHE) || 'null')
  } catch {
    return null
  }
}
