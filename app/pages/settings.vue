<script setup lang="ts">
import type { SupabaseClient } from '@supabase/supabase-js'
import { clampApr, DEFAULT_FINANCING_APR, financingApplicationUrlProblem, financingTerms, MAX_FINANCING_APR, normalizeFinancingApplicationUrl } from '~/utils/financing'
import { serverBuild, type UpdateCheck } from '~/plugins/update.client'
import { closeStore } from '~/composables/useStore'
import { unsavedSignOutCount } from '~/utils/signOutWarning'
import { clearDeviceAccountData } from '~/utils/accountCache'
import { BRAND_SWATCHES, DEFAULT_BRAND } from '~/utils/brand'
import { WEEKDAY_NAMES, closedDaysOf } from '~/utils/jobs'
import { LOGO_TYPES, removeLogo, uploadLogo } from '~/utils/logo'
import { isNativeApp } from '~/utils/nativeApp'
import { companyDetailsLoading } from '~/utils/seedGuard'
import { TECH_CLAIM_OFFLINE_HINT, settleTechClaim, techClaimIsOffline, techClaimSwitchDisabled } from '~/utils/techClaimSetting'
import {
  DEFAULT_QUIET_HOURS_END,
  DEFAULT_QUIET_HOURS_START,
  DEFAULT_TIME_ZONE,
  isIanaTimeZone,
  isNotificationShipped,
  readNotificationSettings,
  reviewUrlProblem,
} from '../../shared/utils/customerNotifications'
import { sameActiveOrg } from '~/utils/orgSession'
import { canEditCompanyTrade, missingGarageCatalog, missingGarageTemplates, missingOtherCatalog, missingOtherTemplates, normalizeTrade, tradeAfterFailedSave, tradeCopy as copyForTrade, tradeErrorMessage, tradeOption, tradeSaveFailed, type Trade } from '~/utils/trade'
import { otherStarterCatalog, starterCatalog } from '~/utils/starter'
import { formatCompanyTime, companyTimeZone } from '../../shared/utils/companyTime'

const storeApi = shallowRef(useStore())
function rebindStore() {
  storeApi.value = useStore()
}
const sync = computed(() => storeApi.value.sync)
const s = computed(() => storeApi.value.state.settings)
const { session, can, signOut } = useSession()
const api = useApi()
const toast = useAppToast()
const supabase: SupabaseClient = useSupabaseClient()
const router = useRouter()
// Sign-out clears session.member while this page is still mounted. Keep the
// membership nullable so teardown cannot read orgId or role off null.
const me = computed(() => session.member)
const msg = ref('')
async function onCompanySwitched() {
  rebindStore()
  await refreshOrgScoped()
}
function setFinancingApr(value: string | number | null | undefined) {
  s.value.financingApr = clampApr(value)
}
function setFinancingAprMax(value: string | number | null | undefined) {
  s.value.financingAprMax = value === '' || value == null ? undefined : clampApr(value)
}
const financingUrlPlaceholder = 'https://'
const financingUrlDraft = ref(typeof s.value.financingApplicationUrl === 'string' ? s.value.financingApplicationUrl : '')
const financingUrlError = ref('')
watch(() => [sync.value.status.settingsReady, s.value.financingApplicationUrl] as const, () => {
  if (!financingUrlError.value) financingUrlDraft.value = typeof s.value.financingApplicationUrl === 'string' ? s.value.financingApplicationUrl : ''
})
function saveFinancingApplicationUrl() {
  if (!can.manage) return
  const trimmed = financingUrlDraft.value.trim()
  financingUrlDraft.value = trimmed
  const problem = financingApplicationUrlProblem(trimmed)
  financingUrlError.value = problem ?? ''
  if (problem) return
  s.value.financingApplicationUrl = normalizeFinancingApplicationUrl(trimmed)
}
watch(financingUrlDraft, () => { saveFinancingApplicationUrl() })
const companyLoading = computed(() => companyDetailsLoading(sync.value.status.settingsReady === true, sync.value.status.state))
const canChangeTrade = computed(() => canEditCompanyTrade(me.value?.role))
const savedTrade = ref<Trade>(normalizeTrade(me.value?.trade))
const companyTrade = ref<Trade>(savedTrade.value)
const tradeBusy = ref(false)
const tradeMsg = ref('')
const tradeFailed = ref(false)
const offerGarageStarter = ref(false)
const offerOtherStarter = ref(false)
const tradeGarage = computed(() => savedTrade.value !== 'other')
const tradeCopy = computed(() => copyForTrade(savedTrade.value))
const currentTradeOption = computed(() => tradeOption(savedTrade.value))
watch(() => me.value?.trade, (t) => {
  savedTrade.value = normalizeTrade(t)
  companyTrade.value = savedTrade.value
})
async function loadTrade() {
  const orgId = me.value?.orgId
  if (!orgId) return
  const { data } = await supabase.from('organizations').select('trade').eq('id', orgId).maybeSingle()
  if (me.value?.orgId !== orgId) return
  savedTrade.value = normalizeTrade((data as { trade?: string } | null)?.trade ?? me.value?.trade)
  companyTrade.value = savedTrade.value
  if (session.member) session.member.trade = savedTrade.value
}
onMounted(() => { void loadTrade() })
function revertTradeSave(message: string) {
  companyTrade.value = tradeAfterFailedSave(savedTrade.value)
  tradeFailed.value = true
  tradeMsg.value = message
}
async function onTradePick(next: Trade) {
  if (!canChangeTrade.value || tradeBusy.value) {
    companyTrade.value = tradeAfterFailedSave(savedTrade.value)
    return
  }
  if (next === savedTrade.value) {
    companyTrade.value = savedTrade.value
    return
  }
  const member = me.value
  if (!member) {
    revertTradeSave('Could not save the trade. Try again.')
    return
  }
  companyTrade.value = next
  tradeBusy.value = true
  tradeFailed.value = false
  tradeMsg.value = ''
  if (!navigator.onLine) {
    tradeBusy.value = false
    revertTradeSave(tradeErrorMessage(false))
    return
  }
  const { data, error } = await supabase.from('organizations').update({ trade: next }).eq('id', member.orgId).select('trade')
  tradeBusy.value = false
  if (tradeSaveFailed({ error, rows: data })) {
    revertTradeSave(tradeErrorMessage(navigator.onLine, error?.message))
    return
  }
  savedTrade.value = next
  companyTrade.value = next
  if (session.member) session.member.trade = next
  tradeFailed.value = false
  tradeMsg.value = 'Saved.'
  offerGarageStarter.value = next === 'garage_doors'
  offerOtherStarter.value = next === 'other'
}
function addGarageStarter() {
  const store = storeApi.value
  const catalog = missingGarageCatalog(store.state.catalog)
  for (const item of catalog) store.state.catalog.push(item)
  const templates = missingGarageTemplates(store.state.templates, starterCatalog())
  for (const t of templates) store.state.templates.push(t)
  offerGarageStarter.value = false
  tradeMsg.value = catalog.length || templates.length ? 'Garage templates and pricebook items added.' : 'Those garage items are already in this company.'
}
function addOtherStarter() {
  const store = storeApi.value
  const catalog = missingOtherCatalog(store.state.catalog)
  for (const item of catalog) store.state.catalog.push(item)
  const templates = missingOtherTemplates(store.state.templates, otherStarterCatalog())
  for (const t of templates) store.state.templates.push(t)
  offerOtherStarter.value = false
  tradeMsg.value = catalog.length || templates.length ? 'Starter templates and pricebook items added.' : 'Those starter items are already in this company.'
}

// ---------- your profile (name/phone/bio shown to customers later) ----------
const profile = reactive({ display_name: me.value?.displayName ?? '', phone: '', bio: '' })
const profileMsg = ref('')
async function loadProfile() {
  const member = me.value
  if (!member) return
  const orgId = member.orgId
  const userId = member.userId
  profile.display_name = member.displayName
  profile.phone = ''
  profile.bio = ''
  profileMsg.value = ''
  const { data } = await supabase.from('members').select('display_name, phone, bio')
    .eq('org_id', orgId).eq('user_id', userId).maybeSingle()
  if (!sameActiveOrg(orgId, me.value?.orgId) || me.value?.userId !== userId) return
  if (data) Object.assign(profile, data)
}
onMounted(() => { void loadProfile() })
async function saveProfile() {
  const member = me.value
  if (!member) return
  profileMsg.value = 'Saving…'
  const { error } = await supabase.from('members').update({ ...profile } as never).eq('org_id', member.orgId).eq('user_id', member.userId)
  profileMsg.value = error ? (navigator.onLine ? error.message : "You're offline. Try again with signal.") : 'Saved.'
  if (!error && session.member) session.member.displayName = profile.display_name
}

// ---------- appearance (this device) and brand (whole company) ----------
const colorMode = useColorMode()
const APPEARANCE = [
  { value: 'light', label: 'Light', icon: 'i-lucide-sun' },
  { value: 'dark', label: 'Dark', icon: 'i-lucide-moon' },
  { value: 'system', label: 'Match device', icon: 'i-lucide-smartphone' },
] as const
const brandKey = computed(() => s.value.brand ?? DEFAULT_BRAND)
const logoInput = ref<HTMLInputElement | null>(null)
const { busy: logoBusy, message: logoMsg, pending: logoPending, start: startLogo, retry: retryLogo, clear: clearLogoUpload } = useLogoUpload(
  () => {
    const member = me.value
    return member ? `qm.logoUpload.${member.orgId}.${member.userId}` : ''
  },
  () => s.value,
  () => sync.value,
  file => {
    const member = me.value
    if (!member) return Promise.reject(new Error('Signed out'))
    return uploadLogo(supabase, member.orgId, file)
  },
  url => void removeLogo(supabase, url),
)
function pickLogo(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void startLogo(file)
}
function clearLogo() {
  const old = s.value.logo
  s.value.logo = undefined
  clearLogoUpload()
  void removeLogo(supabase, old)
}

// ---------- closed days (whole company) ----------
const closedDaysSel = computed(() => closedDaysOf(s.value))
function toggleClosedDay(d: number) {
  const cur = closedDaysOf(s.value)
  s.value.closedDays = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort((a, b) => a - b)
}

// ---------- sync ----------
const syncLabel = computed(() => {
  const st = sync.value.status
  if (st.state === 'syncing') return 'Syncing…'
  if (st.state === 'offline') return st.pending ? `Offline · ${st.pending} change${st.pending > 1 ? 's' : ''} will upload when you have signal` : 'Offline · everything is saved on this device'
  if (st.state === 'error') return `Sync problem: ${st.error}`
  if (st.refused) return `${st.refused} change${st.refused > 1 ? 's' : ''} not saved: no permission. Ask the office.`
  if (st.stuck) return `${st.stuck} change${st.stuck > 1 ? 's' : ''} not confirmed by the server. Kept on this device.`
  if (st.pending) return `${st.pending} change${st.pending > 1 ? 's' : ''} uploading…`
  return st.lastSynced ? `All synced · ${formatCompanyTime(st.lastSynced, companyTimeZone(s.value.timeZone))}` : 'Not synced yet'
})

// A refused job has no screen to open, so the note can always be dismissed.
const hasRefusedJobs = computed(() => (sync.value.status.refused ?? 0) > 0 && sync.value.hasRefusedJobs())

// Next quote number lives on the company record (shared by every device).
const nextNumber = ref(s.value.nextNumber)
watch(() => s.value.nextNumber, (n) => { nextNumber.value = n })
async function saveNextNumber() {
  const n = Math.floor(Number(nextNumber.value))
  if (!n || n < 1) return
  try {
    await sync.value.setNextNumber(n)
    s.value.nextNumber = n
    msg.value = `Next new quote will be #${n} (or the next free number).`
  } catch (e) {
    msg.value = (e as Error).message
  }
}

// ---------- sign out ----------
const signOutOpen = ref(false)
const unsavedSignOut = computed(() => unsavedSignOutCount(sync.value.status))
function doSignOut() {
  // Show the warning from the current count. Waiting on sync.run() delayed it.
  if (unsavedSignOut.value > 0) {
    signOutOpen.value = true
    void sync.value.run()
    return
  }
  void finishSignOut()
}
async function finishSignOut() {
  signOutOpen.value = false
  closeStore(true)
  await signOut()
  router.replace('/login')
}

// ---------- delete account (Apple 5.1.1(v): accounts are created in the app) ----------
interface CompanyAction { orgId: string, name: string }
interface DeletionPreview {
  blocked: string | null
  deleteCompanies: CompanyAction[]
  leaveCompanies: CompanyAction[]
}
const deleteOpen = ref(false)
const deleteBusy = ref(false)
const deleteError = ref('')
const deleteLoading = ref(false)
const preview = ref<DeletionPreview | null>(null)
const confirmText = ref('')
const companyNames = reactive<Record<string, string>>({})

function companyList(companies: CompanyAction[]): string {
  const names = companies.map((company) => company.name)
  if (names.length <= 1) return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** Add a period only when the text does not already end with one ("Co." stays "Co."). */
function closeSentence(text: string): string {
  const trimmed = text.trim()
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`
}

const canDelete = computed(() => !!preview.value && !preview.value.blocked && !deleteLoading.value)
const showUndoWarning = computed(() => canDelete.value)
const canSubmit = computed(() => {
  const plan = preview.value
  if (!plan || plan.blocked || deleteBusy.value) return false
  if (confirmText.value.trim().toLocaleLowerCase('en-US') !== 'delete') return false
  return plan.deleteCompanies.every((company) =>
    (companyNames[company.orgId] ?? '').trim().toLocaleLowerCase('en-US') === company.name.trim().toLocaleLowerCase('en-US'))
})

async function openDelete() {
  deleteOpen.value = true
  deleteBusy.value = false
  deleteError.value = ''
  deleteLoading.value = true
  preview.value = null
  confirmText.value = ''
  for (const key of Object.keys(companyNames)) delete companyNames[key]
  try {
    const plan = await api<DeletionPreview>('/api/account', 'GET')
    preview.value = plan
    for (const company of plan.deleteCompanies) companyNames[company.orgId] = ''
  } catch (e) {
    deleteError.value = (e as Error).message
  } finally {
    deleteLoading.value = false
  }
}

function goTeam() {
  deleteOpen.value = false
  void router.push('/team')
}

async function submitDelete() {
  const plan = preview.value
  if (!plan || !canSubmit.value) return
  deleteBusy.value = true
  deleteError.value = ''
  try {
    await api('/api/account', 'POST', {
      confirm: 'DELETE',
      companyNames: plan.deleteCompanies.map((company) => companyNames[company.orgId] ?? ''),
    })
    try { await signOut() } catch { closeStore(true) }
    await clearDeviceAccountData()
    await router.replace('/login?deleted=1')
  } catch (e) {
    deleteError.value = (e as Error).message
    deleteBusy.value = false
  }
}

// ---------- updates ----------
// Store builds update through the App Store and Google Play. check() on
// native always returns 'current' with an empty server id, so the
// "latest version (Server: )" line would be a lie. Hide it.
const nativeApp = isNativeApp()
const { $checkForUpdate, $applyUpdate } = useNuxtApp()
const buildId = useRuntimeConfig().public.appVersion
const updateMsg = ref('')
async function checkUpdate() {
  updateMsg.value = 'Checking…'
  const result = await ($checkForUpdate as (force?: boolean) => Promise<UpdateCheck>)(true)
  if (result === 'ready') { updateMsg.value = 'Updating…'; await ($applyUpdate as () => Promise<void>)() }
  else if (result === 'current') updateMsg.value = `You have the latest version. (Server: ${serverBuild.value})`
  else updateMsg.value = navigator.onLine ? 'Couldn’t reach the server to check. Try again in a moment.' : 'Offline. Try again with signal.'
}

// ---------- backup (owner/admin only) ----------
function download() {
  if (!can.manage) return
  const blob = new Blob([storeApi.value.exportAll()], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `quote-master-backup-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(a.href)
}

const exportBusy = ref(false)
const exportMsg = ref('')
const exportFailed = ref(false)
async function exportMyData() {
  if (!can.manage || exportBusy.value) return
  exportBusy.value = true
  exportMsg.value = ''
  exportFailed.value = false
  try {
    const { data: { session: auth } } = await supabase.auth.getSession()
    if (!auth?.access_token) throw new Error('Your session expired. Sign in again.')
    const member = me.value
    if (!member) throw new Error('Sign in first.')
    const res = await fetch(`/api/export?orgId=${encodeURIComponent(member.orgId)}`, { headers: { Authorization: `Bearer ${auth.access_token}` } })
    if (!res.ok) {
      let message = 'Could not export your data. Try again.'
      try {
        const body = await res.json() as { statusMessage?: string, message?: string }
        if (typeof body.statusMessage === 'string' && body.statusMessage) message = body.statusMessage
        else if (typeof body.message === 'string' && body.message) message = body.message
      } catch { /* a non-JSON error still uses the fallback */ }
      throw new Error(message)
    }
    const blob = await res.blob()
    const a = document.createElement('a')
    const url = URL.createObjectURL(blob)
    a.href = url
    a.download = `squatchflow-data-${new Date().toISOString().slice(0, 10)}.zip`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1500)
    exportMsg.value = 'Download started.'
  } catch (e) {
    exportFailed.value = true
    exportMsg.value = e instanceof Error && e.message ? e.message : 'Could not export your data. Try again.'
  } finally {
    exportBusy.value = false
  }
}
async function upload(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0]
  if (!f || !can.manage) return
  if (!confirm('Add everything from this backup? Matching quotes and items are replaced with the backup copy; nothing is removed.')) return
  try {
    storeApi.value.importAll(await f.text())
    msg.value = 'Backup restored. It will sync to your team.'
  } catch (err) {
    msg.value = (err as Error).message
  }
}
function reset() {
  if (!can.manage) return
  if (confirm('Reset templates and pricebook to the built-in TrueSafe defaults for the whole team? Your quotes are kept, but any items or templates you created are removed.')) {
    storeApi.value.resetTemplates()
    msg.value = 'Templates and pricebook reset.'
  }
}
const roleName = { owner: 'Owner', admin: 'Admin', tech: 'Tech' }

// ---------- quote validity: tap a preset, or Custom… for any other number ----------
const VALID_PRESETS = [7, 14, 30, 60]
const customDays = ref(!VALID_PRESETS.includes(Number(s.value.validDays)))
const validIsCustom = computed(() => customDays.value || !VALID_PRESETS.includes(Number(s.value.validDays)))
function pickDays(d: number) { customDays.value = false; s.value.validDays = d }

const PRESENT_ORDERS = [
  { value: 'high-low', label: 'Best first' },
  { value: 'low-high', label: 'Good first' },
  { value: 'as-built', label: 'As I arrange' },
] as const

// Customer emails: owner/admin only. Missing keys show the product defaults
// without writing them until someone changes a control.
const TIME_ZONES = [
  { value: 'America/New_York', label: 'Eastern' },
  { value: 'America/Chicago', label: 'Central' },
  { value: 'America/Denver', label: 'Mountain' },
  { value: 'America/Phoenix', label: 'Arizona' },
  { value: 'America/Los_Angeles', label: 'Pacific' },
  { value: 'America/Anchorage', label: 'Alaska' },
  { value: 'Pacific/Honolulu', label: 'Hawaii' },
] as const
const notify = computed(() => {
  const n = readNotificationSettings(s.value)
  // A kind with no sender yet always shows off, whatever is stored.
  if (!isNotificationShipped('day_before')) n.notifyDayBefore = false
  return n
})
const timeZoneChoices = computed(() => {
  const current = typeof s.value.timeZone === 'string' ? s.value.timeZone : ''
  if (current && isIanaTimeZone(current) && !TIME_ZONES.some(z => z.value === current)) {
    return [...TIME_ZONES, { value: current, label: current }]
  }
  return [...TIME_ZONES]
})
const timeZoneProblem = computed(() => {
  const raw = s.value.timeZone
  if (raw == null || raw === '') return ''
  return isIanaTimeZone(raw) ? '' : `That timezone isn't recognized. Emails will use ${DEFAULT_TIME_ZONE} until you pick one.`
})
const reviewUrlDraft = ref(typeof s.value.reviewUrl === 'string' ? s.value.reviewUrl : '')
const reviewUrlError = ref('')
watch(() => [sync.value.status.settingsReady, s.value.reviewUrl] as const, () => {
  if (!reviewUrlError.value) reviewUrlDraft.value = typeof s.value.reviewUrl === 'string' ? s.value.reviewUrl : ''
})
function setNotifyFlag(key: 'notifyJobBooked' | 'notifyDayBefore' | 'notifyJobFinished' | 'notifyTechJobReminders', on: boolean) {
  if (!can.manage) return
  if (key === 'notifyDayBefore' && !isNotificationShipped('day_before')) return
  s.value[key] = on
}
function setQuietHours(key: 'quietHoursStart' | 'quietHoursEnd', value: string) {
  if (!can.manage) return
  s.value[key] = value
}
function setTimeZone(value: string) {
  if (!can.manage) return
  s.value.timeZone = value
}
function onTimeZoneChange(e: Event) {
  setTimeZone((e.target as HTMLSelectElement).value)
}
function saveReviewUrl() {
  if (!can.manage) return
  const problem = reviewUrlProblem(reviewUrlDraft.value)
  reviewUrlError.value = problem ?? ''
  if (problem) return
  s.value.reviewUrl = reviewUrlDraft.value.trim()
}
watch(reviewUrlDraft, () => { saveReviewUrl() })
const syncDot = computed(() => ({ syncing: 'bg-info animate-pulse', offline: 'bg-muted', error: 'bg-error' } as Record<string, string>)[sync.value.status.state] ?? 'bg-success')

// Owner/admin only. The database refuses a tech write even if this switch is forced on.
// The RPC is not in the offline queue, so the switch stays put until it resolves (#405).
const techClaim = ref(false)
const techClaimBusy = ref(false)
const techClaimMsg = ref('')
const browserOnline = ref(typeof navigator === 'undefined' || navigator.onLine !== false)
function trackOnline() {
  browserOnline.value = typeof navigator === 'undefined' || navigator.onLine !== false
}
const techClaimOffline = computed(() => techClaimIsOffline(browserOnline.value, sync.value.status.state))
const techClaimDisabled = computed(() => techClaimSwitchDisabled(techClaimOffline.value, techClaimBusy.value))
let techClaimTouched = false
async function loadTechClaim() {
  techClaimTouched = false
  techClaimMsg.value = ''
  if (!can.manage) {
    techClaim.value = false
    return
  }
  const member = me.value
  if (!member) {
    techClaim.value = false
    return
  }
  const orgId = member.orgId
  const { data, error } = await supabase.from('organizations').select('tech_claim_enabled').eq('id', orgId).maybeSingle()
  if (!sameActiveOrg(orgId, me.value?.orgId) || techClaimTouched || error || !data) return
  techClaim.value = (data as { tech_claim_enabled?: boolean }).tech_claim_enabled === true
}
onMounted(async () => {
  trackOnline()
  addEventListener('online', trackOnline)
  addEventListener('offline', trackOnline)
  await loadTechClaim()
})
async function refreshOrgScoped() {
  nextNumber.value = s.value.nextNumber
  customDays.value = !VALID_PRESETS.includes(Number(s.value.validDays))
  reviewUrlDraft.value = typeof s.value.reviewUrl === 'string' ? s.value.reviewUrl : ''
  reviewUrlError.value = ''
  financingUrlDraft.value = typeof s.value.financingApplicationUrl === 'string' ? s.value.financingApplicationUrl : ''
  financingUrlError.value = ''
  await Promise.all([loadProfile(), loadTechClaim()])
}
watch(() => session.member?.orgId, async (orgId, prev) => {
  if (!orgId || orgId === prev) return
  rebindStore()
  await refreshOrgScoped()
})
onBeforeUnmount(() => {
  removeEventListener('online', trackOnline)
  removeEventListener('offline', trackOnline)
})
async function setTechClaim(next: boolean) {
  if (!can.manage || techClaimDisabled.value) return
  techClaimTouched = true
  const prev = techClaim.value
  techClaimBusy.value = true
  techClaimMsg.value = ''
  let failed = true
  try {
    const member = me.value
    if (!member) return
    const { error } = await supabase.rpc('set_tech_claim_enabled', { p_org_id: member.orgId, p_enabled: next })
    const online = typeof navigator === 'undefined' || navigator.onLine !== false
    // A dropped request can come back with no error while the browser is offline.
    failed = !!error || !online
  } catch {
    failed = true
  }
  const settled = settleTechClaim(prev, next, failed)
  techClaim.value = settled.on
  techClaimBusy.value = false
  techClaimMsg.value = settled.success
  if (settled.error) toast.show(settled.error)
  else sync.value.status.techClaimEnabled = settled.on
}
</script>

<template>
  <div v-if="me" class="page settings-page" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="large-title">Settings</h1>

    <h2 class="sec">Account</h2>
    <UCard :ui="{ body: 'p-0 sm:p-0 divide-y divide-default' }">
      <div class="flex items-center gap-3 p-4">
        <span class="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 font-bold text-primary">{{ (profile.display_name || me.email).slice(0, 1).toUpperCase() }}</span>
        <div class="min-w-0 flex-1">
          <strong class="block break-words">{{ profile.display_name || me.email }}</strong>
          <div class="break-words text-sm text-muted">{{ me.email }} · {{ roleName[me.role] }} · {{ me.orgName }}</div>
        </div>
      </div>
      <div v-if="session.memberships.length > 1" class="p-4">
        <CompanySwitcher @switched="onCompanySwitched" />
      </div>
      <NuxtLink to="/team" class="flex min-h-14 items-center gap-3 p-4">
        <UIcon name="i-lucide-users" class="size-5 shrink-0 text-primary" />
        <div class="min-w-0 flex-1">
          <strong class="block">Team</strong>
          <div class="text-sm text-muted">{{ can.manage ? 'Add techs, change roles, remove access' : 'See who is on the team' }}</div>
        </div>
        <UIcon name="i-lucide-chevron-right" class="size-5 shrink-0 text-muted" />
      </NuxtLink>
      <div class="flex flex-wrap items-center gap-3 p-4">
        <span class="size-2.5 shrink-0 rounded-full" :class="syncDot" />
        <div class="min-w-0 flex-1">
          <strong class="block">Sync</strong>
          <div class="text-sm text-muted">{{ syncLabel }}</div>
        </div>
        <UButton v-if="hasRefusedJobs" color="neutral" variant="outline" class="min-h-11" @click="sync.dismissRefusedJobs()">Dismiss</UButton>
        <UButton color="neutral" variant="outline" icon="i-lucide-refresh-cw" :disabled="sync.status.state === 'syncing'" @click="sync.run()">Sync now</UButton>
      </div>
      <ul v-if="sync.status.refusedItems?.length" class="refused-list" data-testid="refused-items">
        <li v-for="item in sync.status.refusedItems" :key="`${item.kind}:${item.id}:${item.op}`">
          <strong>{{ item.label }}</strong>
          <div class="refused-tech">{{ item.kind }} · {{ item.id.slice(0, 8) }} · {{ item.op }} · {{ item.reason }}</div>
        </li>
      </ul>
      <button type="button" class="flex min-h-14 w-full items-center gap-3 p-4 text-left" @click="openDelete">
        <UIcon name="i-lucide-user-x" class="size-5 shrink-0 text-error" />
        <div class="min-w-0 flex-1">
          <strong class="block text-error">Delete my account</strong>
          <div class="text-sm text-muted">Permanently remove your sign-in and profile</div>
        </div>
      </button>
    </UCard>

    <template v-if="can.manage">
      <h2 class="sec">Jobs</h2>
      <UCard>
        <USwitch
          :model-value="techClaim"
          :disabled="techClaimDisabled"
          :ui="{ root: 'min-h-11 items-center' }"
          label="Let techs pick up open jobs"
          description="Techs see unassigned jobs on My Day and can claim one. Off until you turn it on."
          data-testid="tech-claim-switch"
          @update:model-value="setTechClaim"
        />
        <p v-if="techClaimOffline" class="mt-2 text-sm text-muted" role="status" data-testid="tech-claim-offline">{{ TECH_CLAIM_OFFLINE_HINT }}</p>
        <p v-else-if="techClaimMsg" class="mt-2 text-sm text-muted" role="status">{{ techClaimMsg }}</p>
      </UCard>

      <h2 class="sec">Quotes</h2>
      <UCard>
        <USwitch
          :model-value="s.quoteFollowUp !== false"
          :ui="{ root: 'min-h-11 items-center' }"
          label="Needs follow-up"
          description="Show sent quotes with no answer after 2 days, split by whether the customer opened the link. You send each follow-up yourself. Nothing goes out on its own."
          data-testid="quote-follow-up-switch"
          @update:model-value="s.quoteFollowUp = $event === true"
        />
      </UCard>

      <h2 class="sec">{{ tradeGarage ? 'Tune-ups' : 'Visits' }}</h2>
      <UCard>
        <USwitch
          :model-value="s.tuneUpList !== false"
          :ui="{ root: 'min-h-11 items-center' }"
          :label="tradeCopy.visitSettings"
          description="Show past customers whose last visit is near the interval, or whose warranty ends within 30 days. You send each reminder yourself. Nothing goes out on its own."
          data-testid="tune-up-switch"
          @update:model-value="s.tuneUpList = $event === true"
        />
        <UFormField label="Interval (months)" class="mt-3">
          <UInput
            :model-value="String(s.tuneUpIntervalMonths ?? 12)"
            type="number"
            min="1"
            max="36"
            size="xl"
            class="w-full"
            data-testid="tune-up-interval"
            @update:model-value="s.tuneUpIntervalMonths = Math.min(36, Math.max(1, Math.round(Number($event) || 12)))"
          />
        </UFormField>
      </UCard>

      <h2 id="customer-emails" class="sec">Customer emails</h2>
      <UCard>
        <div class="grid gap-4">
          <p class="text-sm text-muted">Nothing sends until you turn a switch on. Automatic emails wait through quiet hours and go out in the morning.</p>
          <USwitch
            :model-value="notify.notifyJobBooked"
            :ui="{ root: 'min-h-11 items-center' }"
            label="Job booked confirmation"
            description="Email the customer when a job is booked. Off until you turn it on. When it is on, scheduling a job sends the confirmation automatically."
            data-testid="notify-job-booked"
            @update:model-value="setNotifyFlag('notifyJobBooked', $event === true)"
          />
          <USwitch
            :model-value="notify.notifyDayBefore"
            :ui="{ root: 'min-h-11 items-center' }"
            label="Day-before appointment reminder"
            description="Email the customer the morning before the visit. Off until you turn it on."
            data-testid="notify-day-before"
            @update:model-value="setNotifyFlag('notifyDayBefore', $event === true)"
          />
          <USwitch
            :model-value="notify.notifyTechJobReminders"
            :ui="{ root: 'min-h-11 items-center' }"
            label="Tech job reminders (evening-before, morning-of & 1 hour before)"
            description="Email the assigned tech at 6:00 PM the evening before, at 7:00 AM on the job day, and again 1 hour before start. On unless you turn it off. Works even if they never open the app."
            data-testid="notify-tech-job-reminders"
            @update:model-value="setNotifyFlag('notifyTechJobReminders', $event === true)"
          />
          <USwitch
            :model-value="notify.notifyJobFinished"
            :ui="{ root: 'min-h-11 items-center' }"
            label="Job finished email"
            description="Email the customer when the job is finished. If a Google review link is saved, that same email includes one review button. Every finished customer is asked. There is no rating filter."
            data-testid="notify-job-finished"
            @update:model-value="setNotifyFlag('notifyJobFinished', $event === true)"
          />
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField label="Quiet hours start">
              <UInput
                :model-value="s.quietHoursStart || DEFAULT_QUIET_HOURS_START"
                type="time"
                size="xl"
                class="w-full"
                data-testid="quiet-hours-start"
                @update:model-value="setQuietHours('quietHoursStart', String($event || DEFAULT_QUIET_HOURS_START))"
              />
            </UFormField>
            <UFormField label="Quiet hours end">
              <UInput
                :model-value="s.quietHoursEnd || DEFAULT_QUIET_HOURS_END"
                type="time"
                size="xl"
                class="w-full"
                data-testid="quiet-hours-end"
                @update:model-value="setQuietHours('quietHoursEnd', String($event || DEFAULT_QUIET_HOURS_END))"
              />
            </UFormField>
          </div>
          <p class="text-sm text-muted">Automatic emails wait until quiet hours end. Default is 9:00 PM to 8:00 AM in the company timezone.</p>
          <UFormField label="Company timezone">
            <select
              class="input min-h-11 w-full"
              :value="isIanaTimeZone(s.timeZone) ? s.timeZone : DEFAULT_TIME_ZONE"
              data-testid="company-timezone"
              @change="onTimeZoneChange"
            >
              <option v-for="zone in timeZoneChoices" :key="zone.value" :value="zone.value">{{ zone.label }}</option>
            </select>
          </UFormField>
          <p v-if="timeZoneProblem" class="text-sm font-semibold text-error" role="alert">{{ timeZoneProblem }}</p>
          <UFormField label="Google review link"><UInput v-model="reviewUrlDraft" size="xl" class="w-full" data-testid="review-url" @blur="saveReviewUrl" /></UFormField>
          <p v-if="reviewUrlError" class="text-sm font-semibold text-error" role="alert" data-testid="review-url-error">{{ reviewUrlError }}</p>
          <p v-else class="text-sm text-muted">Leave blank to omit the review button. Use the direct Google write-a-review link for this company.</p>
        </div>
      </UCard>
    </template>

    <template v-if="can.manage">
      <h2 class="sec">Billing</h2>
      <BillingSection :key="me.orgId" />
      <h2 class="sec">Dictation Usage</h2>
      <DictationUsageCard :key="me.orgId" />
    </template>

    <h2 class="sec">Your Profile · Customers Will See This</h2>
    <UCard>
      <div class="grid gap-3">
        <div class="grid gap-3 sm:grid-cols-2">
          <UFormField label="Your name"><UInput v-model="profile.display_name" size="xl" class="w-full" autocapitalize="words" placeholder="Andrew White" /></UFormField>
          <UFormField label="Mobile"><UInput v-model="profile.phone" size="xl" class="w-full" type="tel" inputmode="tel" /></UFormField>
        </div>
        <UFormField label="Short bio">
          <UTextarea v-model="profile.bio" :rows="2" class="w-full" :placeholder="tradeGarage ? 'Owner, 10 years fixing garage doors in Garland…' : 'Owner, 10 years in home services…'" />
          <div class="mt-2"><DictateButton v-model="profile.bio" /></div>
        </UFormField>
        <div class="flex flex-wrap items-center gap-3">
          <UButton size="xl" icon="i-lucide-save" @click="saveProfile">Save profile</UButton>
          <span class="text-sm text-muted">{{ profileMsg }}</span>
        </div>
      </div>
    </UCard>

    <h2 class="sec">Appearance · This Device</h2>
    <UCard>
      <div class="grid gap-3">
        <div class="grid grid-cols-3 gap-2" role="group" aria-label="Appearance">
          <UButton
            v-for="a in APPEARANCE" :key="a.value" size="xl" block :icon="a.icon" :aria-pressed="colorMode.preference === a.value"
            :color="colorMode.preference === a.value ? 'primary' : 'neutral'" :variant="colorMode.preference === a.value ? 'solid' : 'outline'"
            @click="colorMode.preference = a.value"
          >{{ a.label }}</UButton>
        </div>
        <p class="text-sm text-muted">Light is easiest to read outside in the sun. Customer pages and Present always stay light.</p>
      </div>
    </UCard>

    <h2 class="sec">Company · Trade</h2>
    <UCard>
      <div class="grid gap-3">
        <p class="text-sm text-muted">Sets the tools and wording for your company. Existing work stays saved.</p>
        <div v-if="!canChangeTrade" data-testid="settings-trade-readonly">
          <p class="font-semibold">{{ currentTradeOption.label }}</p>
          <p class="text-sm">{{ currentTradeOption.hint }}</p>
          <p class="text-sm">Only the owner can change the company trade.</p>
        </div>
        <div v-else data-testid="settings-trade">
          <TradePicker :model-value="companyTrade" name="settings-trade" :disabled="tradeBusy" @update:model-value="onTradePick" />
        </div>
        <p v-if="tradeMsg && tradeFailed" class="flex items-start gap-2 rounded-xl bg-error/10 p-3 text-sm font-semibold text-error" role="alert" data-testid="settings-trade-msg">
          <UIcon name="i-lucide-circle-alert" class="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <span>{{ tradeMsg }}</span>
        </p>
        <p v-else-if="tradeMsg" class="text-sm text-muted" role="status" data-testid="settings-trade-msg">{{ tradeMsg }}</p>
        <div v-if="offerGarageStarter" class="grid gap-2 rounded-xl border border-default p-3" data-testid="garage-starter-offer">
          <p>Add the garage-door templates and pricebook items that are not already in this company?</p>
          <div class="flex flex-wrap gap-2">
            <UButton size="xl" class="min-h-11" data-testid="add-garage-starter" :disabled="tradeBusy" @click="addGarageStarter">Add garage templates and pricebook</UButton>
            <UButton size="xl" color="neutral" variant="ghost" class="min-h-11" data-testid="skip-garage-starter" @click="offerGarageStarter = false">Not now</UButton>
          </div>
        </div>
        <div v-if="offerOtherStarter" class="grid gap-2 rounded-xl border border-default p-3" data-testid="other-starter-offer">
          <p>Add the starter templates and pricebook items that are not already in this company?</p>
          <div class="flex flex-wrap gap-2">
            <UButton size="xl" class="min-h-11" data-testid="add-other-starter" :disabled="tradeBusy" @click="addOtherStarter">Add starter templates and pricebook</UButton>
            <UButton size="xl" color="neutral" variant="ghost" class="min-h-11" data-testid="skip-other-starter" @click="offerOtherStarter = false">Not now</UButton>
          </div>
        </div>
      </div>
    </UCard>

    <p v-if="!can.manage" class="mx-1 mt-6 text-sm text-muted">Business settings below are managed by your owner or admin.</p>

    <fieldset :disabled="!can.manage" class="plain">
      <h2 class="sec">Business · Shown on Every Quote</h2>
      <UCard>
        <div v-if="companyLoading" class="grid gap-3" role="status" aria-busy="true" aria-label="Loading company details" data-testid="settings-company-loading">
          <p class="text-sm text-muted">Loading your company details…</p>
          <span class="skel" />
          <span class="skel short" />
        </div>
        <div v-else class="grid gap-3 sm:grid-cols-2">
          <UFormField label="Business name"><UInput v-model="s.businessName" size="xl" class="w-full" /></UFormField>
          <UFormField label="Prepared by"><UInput v-model="s.preparedBy" size="xl" class="w-full" placeholder="Your name" /></UFormField>
          <UFormField label="Phone · approvals are texted here"><UInput v-model="s.phone" size="xl" class="w-full" type="tel" /></UFormField>
          <UFormField label="Email"><UInput v-model="s.email" size="xl" class="w-full" type="email" /></UFormField>
          <UFormField label="Website"><UInput v-model="s.website" size="xl" class="w-full" /></UFormField>
          <UFormField label="License # (optional)"><UInput v-model="s.license" size="xl" class="w-full" /></UFormField>
        </div>
      </UCard>

      <h2 class="sec">Closed Days · The Whole Team Sees It</h2>
      <UCard>
        <div class="grid gap-3">
          <div class="flex flex-wrap gap-2" role="group" aria-label="Closed days">
            <UButton
              v-for="(name, d) in WEEKDAY_NAMES" :key="d" type="button" size="xl" class="min-w-14 justify-center" :aria-label="name"
              :aria-pressed="closedDaysSel.includes(d)" :color="closedDaysSel.includes(d) ? 'primary' : 'neutral'"
              :variant="closedDaysSel.includes(d) ? 'solid' : 'outline'" @click="toggleClosedDay(d)"
            >{{ name.slice(0, 3) }}</UButton>
          </div>
          <p class="text-sm text-muted">Scheduling a job on a closed day warns right away and asks again before saving.</p>
        </div>
      </UCard>

      <h2 class="sec">Brand Color · The Whole Team Sees It</h2>
      <UCard>
        <div class="grid gap-3">
          <div class="swatches" role="group" aria-label="Brand color">
            <button
              v-for="b in BRAND_SWATCHES" :key="b.key" type="button" class="swatch"
              :aria-pressed="brandKey === b.key" :data-brand="b.key" @click="s.brand = b.key"
            >
              <span class="sw-dot" :style="{ background: `var(--color-${b.scale}-${b.light})` }">
                <UIcon v-if="brandKey === b.key" name="i-lucide-check" class="size-5" />
              </span>
              <span>{{ b.label }}{{ b.key === 'navy' ? ' (default)' : '' }}</span>
            </button>
          </div>
          <p class="text-sm text-muted">Used for buttons, tabs and highlights. Every color here is checked to stay readable in light and dark mode.</p>
        </div>
      </UCard>

      <template v-if="can.manage">
        <h2 class="sec">Logo · On Your Quotes, Invoices and Customer Pages</h2>
        <UCard>
          <div class="flex flex-wrap items-center gap-4">
            <div class="logo-box" :class="{ empty: !s.logo }">
              <img v-if="s.logo" :src="s.logo" alt="Company logo" data-testid="logo-preview">
              <UIcon v-else name="i-lucide-image" class="size-7" />
            </div>
            <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <label :class="logoBusy || logoPending ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'">
                <UButton as="span" :class="{ 'pointer-events-none': logoBusy || logoPending }" size="xl" class="tap-44" :loading="logoBusy" :disabled="logoPending" icon="i-lucide-upload" color="neutral" variant="outline">{{ s.logo ? 'Replace logo' : 'Upload logo' }}</UButton>
                <input ref="logoInput" type="file" :accept="LOGO_TYPES.join(',')" class="sr-only" aria-label="Upload logo" :disabled="logoBusy || logoPending" @change="pickLogo">
              </label>
              <UButton v-if="s.logo" :disabled="logoBusy || logoPending" size="xl" color="neutral" variant="ghost" icon="i-lucide-trash-2" @click="clearLogo">Remove</UButton>
              <p class="basis-full text-sm text-muted">PNG, JPEG or WebP. A square or wide logo on a transparent or white background looks best.</p>
              <div class="basis-full text-sm">
                <p role="status" class="text-muted">
                  <template v-if="logoBusy">Uploading logo…</template>
                  <template v-else-if="logoPending && sync.status.state !== 'error'">Logo uploaded. Waiting to sync your changes.</template>
                </p>
                <p role="alert" class="font-semibold text-error">
                  <template v-if="logoMsg">{{ logoMsg }}</template>
                  <template v-else-if="logoPending && sync.status.state === 'error'">Logo uploaded, but we couldn’t sync your changes.</template>
                </p>
              </div>
              <UButton v-if="logoMsg || (logoPending && sync.status.state !== 'syncing')" size="xl" class="tap-44" color="neutral" variant="outline" @click="retryLogo(logoInput)">Retry</UButton>
            </div>
          </div>
        </UCard>
      </template>

      <h2 class="sec">Trust · Leave Blank to Hide</h2>
      <UCard>
        <div v-if="companyLoading" class="grid gap-3" role="status" aria-busy="true" aria-label="Loading company details">
          <span class="skel" />
          <span class="skel short" />
        </div>
        <div v-else class="grid gap-3 sm:grid-cols-2">
          <UFormField label="Google rating"><UInput v-model="s.rating" size="xl" class="w-full" inputmode="decimal" placeholder="5.0" /></UFormField>
          <UFormField label="Number of reviews"><UInput v-model="s.reviewCount" size="xl" class="w-full" inputmode="numeric" placeholder="87" /></UFormField>
        </div>
      </UCard>

      <h2 class="sec">Quote Financing</h2>
      <UCard>
        <USwitch v-model="s.showFinancing" label="Show financing monthly previews" :ui="{ root: 'min-h-11 items-center' }" />
        <p class="mt-2 text-sm text-muted">Shows a monthly estimate under each option total in the builder, Present, and the customer link. Off by default.</p>
        <UFormField label="Preview term (months)" class="mt-3">
          <div class="term-picks" role="group" aria-label="Preview term (months)">
            <UButton
              v-for="term in financingTerms" :key="term" size="xl" class="term-pick justify-center"
              :aria-pressed="(s.financingTerm ?? 36) === term"
              :variant="(s.financingTerm ?? 36) === term ? 'solid' : 'outline'"
              @click="s.financingTerm = term"
            >{{ term }}</UButton>
          </div>
        </UFormField>
        <div class="mt-3 grid gap-3 sm:grid-cols-2">
          <UFormField label="Representative APR (%)" help="Wisetack’s published example uses 9.9%. Offers range from 0% to 35.9%.">
            <UInput
              :model-value="s.financingApr ?? 0"
              size="xl" class="w-full" type="number" inputmode="decimal" min="0" :max="MAX_FINANCING_APR" step="0.1"
              :placeholder="String(DEFAULT_FINANCING_APR)"
              @update:model-value="setFinancingApr"
            />
          </UFormField>
          <UFormField label="Highest APR (%)" help="Optional. When set, quotes show “from” the lowest rate.">
            <UInput
              :model-value="s.financingAprMax ?? undefined"
              size="xl" class="w-full" type="number" inputmode="decimal" min="0" :max="MAX_FINANCING_APR" step="0.1"
              placeholder="Optional"
              @update:model-value="setFinancingAprMax"
            />
          </UFormField>
        </div>
        <UFormField label="Financing application URL" help="Optional. Paste the company pre-qualification or application link, for example Wisetack, Hearth, or Synchrony. Leave blank to hide Apply for financing." class="mt-3">
          <UInput v-model="financingUrlDraft" size="xl" class="w-full" :placeholder="financingUrlPlaceholder" data-testid="financing-application-url" @blur="saveFinancingApplicationUrl" />
        </UFormField>
        <p v-if="financingUrlError" class="mt-2 text-sm font-semibold text-error" role="alert" data-testid="financing-application-url-error">{{ financingUrlError }}</p>
      </UCard>

      <h2 class="sec">Quote Fine Print</h2>
      <UCard>
        <div class="grid gap-4">
          <UFormField label="Terms"><UTextarea v-model="s.terms" :rows="3" class="w-full" /></UFormField>
          <UFormField label="Quotes valid for (days)">
            <div class="flex flex-wrap gap-2" role="group" aria-label="Quotes valid for (days)">
              <UButton
                v-for="d in VALID_PRESETS" :key="d" size="xl" class="min-w-14 justify-center" :aria-pressed="!validIsCustom && Number(s.validDays) === d"
                :color="!validIsCustom && Number(s.validDays) === d ? 'primary' : 'neutral'" :variant="!validIsCustom && Number(s.validDays) === d ? 'solid' : 'outline'"
                @click="pickDays(d)"
              >{{ d }}</UButton>
              <UButton
                size="xl" :aria-pressed="validIsCustom" :color="validIsCustom ? 'primary' : 'neutral'" :variant="validIsCustom ? 'solid' : 'outline'"
                @click="customDays = true"
              >Custom…</UButton>
            </div>
            <UInput v-if="validIsCustom" v-model.number="s.validDays" size="xl" class="mt-2 w-full sm:w-40" inputmode="numeric" aria-label="Custom days" />
          </UFormField>
          <UFormField label="Next quote number">
            <div class="flex gap-2">
              <UInput v-model.number="nextNumber" size="xl" class="w-full sm:w-40" inputmode="numeric" />
              <UButton size="xl" :disabled="nextNumber === s.nextNumber" @click="saveNextNumber">Set</UButton>
            </div>
          </UFormField>
        </div>
      </UCard>

      <h2 class="sec">Warranties</h2>
      <UCard>
        <USwitch v-model="s.warrantyTransferable" :ui="{ root: 'min-h-11 items-center' }" label="Warranties can transfer to a new homeowner" description="Off (the default): coverage ends with the customer who bought the work, and nothing in the app promises otherwise. On: the office can transfer a warranty record when a house sells." />
      </UCard>

      <h2 class="sec">Presenting</h2>
      <UCard>
        <div class="grid gap-3">
          <div>
            <span class="mb-1.5 block text-sm font-semibold text-toned">Order the customer sees options in</span>
            <div class="grid gap-2 sm:grid-cols-3">
              <UButton
                v-for="o in PRESENT_ORDERS" :key="o.value" size="xl" block :aria-pressed="s.presentOrder === o.value"
                :color="s.presentOrder === o.value ? 'primary' : 'neutral'" :variant="s.presentOrder === o.value ? 'solid' : 'outline'"
                @click="s.presentOrder = o.value"
              >{{ o.label }}</UButton>
            </div>
          </div>
          <p class="text-sm text-muted">
            Best first is top-down presenting: start with the most complete option and work down, so every option after it feels like a step down rather than an upsell.
            "Present" on your device walks through one option at a time in this order, then shows them all side by side to choose.
          </p>
        </div>
      </UCard>
    </fieldset>

    <StripeConnectCard v-if="can.manage" :key="me.orgId" />

    <template v-if="can.manage">
      <h2 class="sec">On This Device</h2>
      <UCard>
        <USwitch v-model="s.showMargins" :ui="{ root: 'min-h-11 items-center' }" label="Show my costs and gross margin" description="Costs are never shown to customers or included in shared links." />
      </UCard>
    </template>

    <h2 class="sec">App Version</h2>
    <UCard>
      <div class="flex flex-wrap items-center gap-3">
        <div class="min-w-44 flex-1">
          <div class="tabular-nums font-bold">Build {{ buildId }}</div>
          <div v-if="nativeApp" class="text-sm text-muted">Updates are installed from the App Store or Google Play.</div>
          <div v-else class="text-sm text-muted">{{ updateMsg || 'Updates also show as a banner at the top when you open the app.' }}</div>
        </div>
        <UButton v-if="!nativeApp" size="xl" color="neutral" variant="outline" icon="i-lucide-download" @click="checkUpdate">Check for updates</UButton>
      </div>
    </UCard>

    <template v-if="me?.role === 'owner'">
      <h2 id="housecall-import" class="sec">Import from Housecall Pro</h2>
      <HcpCustomerImport :key="`hcp-customers-${me.orgId}`" />
      <HcpPricebookImport :key="`hcp-pricebook-${me.orgId}`" />
      <HcpJobImport :key="`hcp-jobs-${me.orgId}`" />
    </template>

    <template v-if="can.manage">
      <h2 id="draft-templates" class="sec">Draft templates</h2>
      <UCard>
        <p class="mb-3 text-sm text-muted">
          Drafts built from your imported price book and from quotes this company has sent or had approved stay off to the side until you save one.
          Saving copies each price from the price book. Discarding a draft does not change your templates.
        </p>
        <UButton to="/template-drafts" size="xl" class="min-h-11">Review draft templates</UButton>
      </UCard>
    </template>

    <template v-if="can.manage">
      <h2 class="sec">Export my data</h2>
      <UCard>
        <p class="mb-3.5 text-sm text-muted">
          Download one ZIP of your customers, price book, quotes, jobs, invoices, payments, and warranties. Photos and attachments are not included.
        </p>
        <UButton size="xl" class="min-h-11" icon="i-lucide-download" data-testid="export-my-data" :loading="exportBusy" :disabled="exportBusy" @click="exportMyData">Export my data</UButton>
        <p v-if="exportMsg" class="mt-2 text-sm" :class="exportFailed ? 'font-semibold text-error' : 'text-muted'" :role="exportFailed ? 'alert' : 'status'">{{ exportMsg }}</p>
      </UCard>
    </template>

    <!-- Owner/admin only: a backup is the whole company's data, and restore overwrites. -->
    <template v-if="can.manage">
      <h2 class="sec">Backup</h2>
      <UCard>
        <p class="mb-3.5 text-sm text-muted">
          Everything is saved to your team's account automatically. A backup file is an extra copy you keep yourself.
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <UButton size="xl" color="neutral" variant="outline" icon="i-lucide-download" @click="download">Download backup</UButton>
          <label class="cursor-pointer">
            <UButton as="span" size="xl" class="tap-44" color="neutral" variant="outline" icon="i-lucide-upload">Restore backup</UButton>
            <input type="file" accept="application/json,.json" class="sr-only" aria-label="Restore backup" @change="upload">
          </label>
          <span class="flex-1" />
          <UButton size="xl" color="error" variant="outline" icon="i-lucide-rotate-ccw" @click="reset">Reset pricebook</UButton>
        </div>
      </UCard>
    </template>
    <p v-if="msg" class="mx-1 mt-3 font-semibold">{{ msg }}</p>

    <UButton class="mt-7" size="xl" block color="error" variant="outline" icon="i-lucide-log-out" @click="doSignOut">Sign out</UButton>

    <UModal v-model:open="deleteOpen" title="Delete your account?" :description="showUndoWarning ? `This can't be undone.` : undefined" :scrollable="false" :dismissible="!deleteBusy" :close="{ class: 'min-h-11 min-w-11' }" :ui="{ description: 'mt-1 text-base font-bold text-highlighted', body: 'overflow-y-auto', footer: 'sticky bottom-0 z-10 shrink-0 bg-default' }">
      <template #body>
        <div class="grid gap-3 text-sm">
          <p v-if="deleteLoading">Checking your account…</p>
          <p v-else-if="deleteError && !preview" class="font-semibold text-error" role="alert">{{ deleteError }}</p>
          <template v-else-if="preview?.blocked">
            <p>{{ preview.blocked }}</p>
          </template>
          <template v-else-if="preview">
            <p>This permanently deletes your sign-in and your profile. You won't be able to sign in again.</p>
            <p v-if="preview.leaveCompanies.length">
              You'll be removed from {{ closeSentence(companyList(preview.leaveCompanies)) }}
              {{ preview.leaveCompanies.length === 1 ? 'That company keeps its quotes and customers.' : 'Those companies keep their quotes and customers.' }}
            </p>
            <p v-for="company in preview.deleteCompanies" :key="company.orgId">
              <strong>{{ company.name }}</strong> and all of its data will be deleted, including quotes, customers, jobs, invoices, and photos.
            </p>
            <p>Anything still only on this device is deleted too.</p>
            <UFormField label="Type DELETE to confirm">
              <UInput v-model="confirmText" size="xl" class="min-h-11 w-full" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" />
            </UFormField>
            <UFormField v-for="company in preview.deleteCompanies" :key="`${company.orgId}-name`" :label="`Type ${company.name} to confirm`" help="The company name must match." :ui="{ label: 'whitespace-normal', help: 'mt-1.5 text-sm text-muted' }">
              <UInput v-model="companyNames[company.orgId]" size="xl" class="min-h-11 w-full" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" />
            </UFormField>
            <p v-if="deleteError" class="font-semibold text-error" role="alert">{{ deleteError }}</p>
          </template>
        </div>
      </template>
      <template #footer>
        <div class="delete-footer flex w-full flex-wrap justify-end gap-2">
          <UButton color="neutral" variant="outline" size="xl" class="min-h-11" :disabled="deleteBusy" @click="deleteOpen = false">{{ canDelete ? 'Cancel' : 'Close' }}</UButton>
          <UButton v-if="preview?.blocked" size="xl" class="min-h-11" @click="goTeam">Go to Team</UButton>
          <UButton v-else-if="deleteError && !preview && !deleteLoading" size="xl" class="min-h-11" @click="openDelete">Try again</UButton>
          <UButton v-else-if="canDelete" :color="canSubmit || deleteBusy ? 'error' : 'neutral'" :variant="canSubmit || deleteBusy ? 'solid' : 'outline'" size="xl" class="min-h-11 delete-off" :loading="deleteBusy" :disabled="!canSubmit" @click="submitDelete">Delete my account</UButton>
        </div>
      </template>
    </UModal>
    <SignOutConfirm :open="signOutOpen" :unsaved="unsavedSignOut" @confirm="finishSignOut" @cancel="signOutOpen = false" />
  </div>
</template>

<style scoped>
/* 44px minimum tap target for every control on this page (#105). */
.settings-page :deep(button:not([role="switch"]):not([role="checkbox"]):not([role="radio"])),
.settings-page :deep(input:not([type="file"])),
.settings-page :deep(.tap-44) { min-height: 44px; }
.sec { font-size: var(--qm-text-section); font-weight: 600; line-height: 1.2; margin: 24px 4px 8px; }
.refused-list { list-style: none; margin: 0; padding: 0 16px 12px; display: grid; gap: 8px; }
.refused-list strong { display: block; font-size: 14px; }
.refused-tech { margin-top: 2px; font-size: 12px; color: var(--ui-text-muted); }
.term-picks { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px; }
.term-picks :deep(.term-pick) { width: 100%; min-width: 0; min-height: 44px; }
.logo-box { width: 88px; height: 88px; border-radius: var(--qm-radius-lg); border: 1px solid var(--ui-border); background: #fff; display: grid; place-items: center; overflow: hidden; flex: 0 0 auto; }
.logo-box.empty { background: var(--ui-bg-muted); color: var(--ui-text-muted); border-style: dashed; }
.logo-box img { max-width: 100%; max-height: 100%; object-fit: contain; padding: 8px; }
.skel { display: block; height: 44px; border-radius: 8px; background: var(--ui-bg-muted); }
.skel.short { width: 55%; }
.plain { border: 0; margin: 0; padding: 0; min-width: 0; }
.plain:disabled { opacity: .7; }
.swatches { display: grid; grid-template-columns: repeat(auto-fill, minmax(84px, 1fr)); gap: 6px; }
.swatch { display: grid; justify-items: center; gap: 6px; padding: 8px 4px; min-height: 44px; border: 0; border-radius: var(--qm-radius-md); background: none; font-size: var(--qm-text-sm); font-weight: 600; color: var(--ui-text-toned); text-align: center; }
.swatch[aria-pressed="true"] { background: var(--ui-bg-elevated); color: var(--ui-text-highlighted); }
.sw-dot { width: 44px; height: 44px; border-radius: 50%; display: grid; place-items: center; color: #fff; box-shadow: 0 0 0 2px var(--ui-border-accented); }
fieldset:disabled .swatch { cursor: default; }
/* Disabled Delete sits in the teleported modal, so it is not under .settings-page.
   Neutral fill and a dashed border, in light and dark, instead of a faded red. */
.delete-footer :deep(button.delete-off:disabled) {
  opacity: 1 !important;
  background: var(--ui-bg-muted) !important;
  color: var(--ui-text-muted) !important;
  border: 1px dashed var(--ui-border) !important;
  box-shadow: none !important;
}
</style>
