import { reactive } from 'vue'
import { clearBillingCache } from '~/composables/useCompanyBilling'
import { clearLocalOrgCaches } from '~/utils/accountCache'
import { isUnreachable, missingAuthResult } from '~/utils/boundedFetch'
import {
  clearOrgSessionCache,
  pickMembership,
  queryOrgId,
  readCachedMemberships,
  readStoredOrgId,
  writeCachedMemberships,
  writeStoredOrgId,
} from '~/utils/orgSession'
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
  /** Company trade. Missing means garage_doors so existing shops stay unchanged. */
  trade?: string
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

const session = reactive<{
  ready: boolean
  member: Membership | null
  memberships: Membership[]
  error: string
  reachError: boolean
}>({
  ready: false,
  member: null,
  memberships: [],
  error: '',
  // Supabase could not be reached and this device has no saved membership to open with.
  reachError: false,
})

type MemberRow = {
  org_id: string
  role: Role
  email: string
  display_name: string
  organizations: { name: string, settings?: Partial<Settings> | null, trade?: string | null } | { name: string, settings?: Partial<Settings> | null, trade?: string | null }[] | null
}

function orgFromRow(row: MemberRow): { name: string, settings?: Partial<Settings> | null, trade?: string | null } {
  const org = row.organizations
  if (!org) return { name: '' }
  return Array.isArray(org) ? (org[0] ?? { name: '' }) : org
}

function membershipFromRow(userId: string, fallbackEmail: string, row: MemberRow): Membership {
  const org = orgFromRow(row)
  const orgSettings = org.settings
  const onboarded = !!orgSettings?.onboardedAt
  return {
    userId,
    email: row.email || fallbackEmail,
    orgId: row.org_id,
    orgName: org.name ?? '',
    role: row.role,
    displayName: row.display_name,
    onboarded,
    wizardUnfinished: onboarded && row.role === 'owner' && !orgSettings?.onboarding?.finished,
    orgSettings: orgSettings ?? null,
    trade: org.trade === 'other' ? 'other' : 'garage_doors',
  }
}

function applyActive(member: Membership, memberships: Membership[]) {
  session.member = member
  session.memberships = memberships
  localStorage.setItem(CACHE, JSON.stringify(member))
  writeStoredOrgId(member.orgId)
  writeCachedMemberships(memberships)
}

export function useSession() {
  const supabase = useSupabaseClient()

  /** Load (or refresh) the signed-in user's memberships and pick the active company. */
  async function load({ afterSignIn = false, preferredOrgId }: { afterSignIn?: boolean, preferredOrgId?: string } = {}): Promise<Membership | null> {
    const cached = readCache()
    const cachedMemberships = readCachedMemberships()
    // A garage with no signal must open immediately, even if the auth token
    // expired while the phone was asleep. The cached membership is already
    // the offline authority (RLS still protects every request); the normal
    // refresh below runs as soon as there is a connection.
    if (!afterSignIn && typeof navigator !== 'undefined' && navigator.onLine === false && cached) {
      session.member = cached
      session.memberships = cachedMemberships.length ? cachedMemberships : [cached]
      return cached
    }
    const { data: { session: s }, error: sessionError } = await supabase.auth.getSession()
    session.error = ''
    if (!s) {
      const missing = missingAuthResult(afterSignIn, !!cached, sessionError)
      if (missing.useCache && cached) {
        session.member = cached
        session.memberships = cachedMemberships.length ? cachedMemberships : [cached]
        session.reachError = false
        return cached
      }
      session.member = null
      session.memberships = []
      session.reachError = missing.reachError
      if (afterSignIn && !missing.reachError) session.error = 'Your session expired. Sign in again.'
      return null
    }
    let checkingRemoval = false
    try {
      const { data, error } = await supabase
        .from('members')
        .select('org_id, role, email, display_name, active, organizations(name, settings, trade)')
        .eq('user_id', s.user.id)
        .eq('active', true)
        .order('created_at')
        .abortSignal(AbortSignal.timeout(5000))
      if (error) throw error
      const rows = (data ?? []) as unknown as MemberRow[]
      const memberships = rows
        .filter((row) => typeof row.org_id === 'string' && row.org_id)
        .map((row) => membershipFromRow(s.user.id, s.user.email || '', row))
      if (!memberships.length) {
        // Signed in but on no active team. A removed member (inactive row) gets a
        // message; anyone with no row at all goes to /onboarding.
        session.member = null
        session.memberships = []
        // RLS hides inactive rows. Only offer setup after confirming there are none.
        checkingRemoval = true
        localStorage.removeItem(CACHE)
        clearOrgSessionCache()
        const { removed } = await $fetch<{ removed: boolean }>('/api/onboarding/status', { headers: { Authorization: `Bearer ${s.access_token}` } })
        session.error = removed ? NOT_ON_TEAM : ''
        return null
      }
      const chosen = pickMembership(memberships, queryOrgId(preferredOrgId), readStoredOrgId()) ?? memberships[0]!
      applyActive(chosen, memberships)
      session.reachError = false
    } catch (err) {
      // A failed lookup is not evidence that the verified user needs a company.
      const network = isUnreachable(err)
      if (afterSignIn || checkingRemoval) {
        session.member = null
        session.memberships = []
        session.reachError = network
        session.error = network ? '' : 'We couldn’t check your company. Check your connection and sign in again.'
        return null
      }
      // Offline or a network blip: fall back to the last known membership.
      session.member = cached?.userId === s.user.id ? cached : null
      session.memberships = session.member
        ? (cachedMemberships.filter((m) => m.userId === s.user.id).length ? cachedMemberships.filter((m) => m.userId === s.user.id) : [session.member])
        : []
      session.reachError = !session.member && network
    }
    return session.member
  }

  /**
   * Open another company this account already belongs to. The previous
   * company's in-memory store is closed first so lists, photos, and billing
   * cannot leak across tenants. Disk copies stay keyed by org and person.
   */
  async function switchOrg(orgId: string): Promise<Membership | null> {
    const next = session.memberships.find((m) => m.orgId === orgId)
    if (!next) return session.member
    if (session.member?.orgId === orgId && session.member.userId === next.userId) return session.member
    const { closeStore, flushPendingSaves, initStore } = await import('~/composables/useStore')
    await flushPendingSaves()
    applyActive(next, session.memberships)
    clearBillingCache()
    closeStore(false)
    await initStore(next)
    return next
  }

  async function signOut(opts: { keepLocalWork?: boolean } = {}) {
    userSigningOut = !opts.keepLocalWork
    try {
      await supabase.auth.signOut({ scope: opts.keepLocalWork ? 'local' : 'global' })
    } finally {
      userSigningOut = false
      // The auth user may already be gone (account deletion). Still drop the
      // local session so the app doesn't keep treating them as signed in.
      localStorage.removeItem(CACHE)
      clearOrgSessionCache()
      clearBillingCache()
      // Org caches such as qm.<org>.team hold names and emails. A failed
      // refresh never calls signOut, so those copies stay for offline use (#389).
      // A dead session keeps those copies and the unsynced queue.
      if (!opts.keepLocalWork) clearLocalOrgCaches()
      session.member = null
      session.memberships = []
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

  return { session, load, switchOrg, signOut, can }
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
