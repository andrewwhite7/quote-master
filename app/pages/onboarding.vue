<script setup lang="ts">
// Self-serve setup wizard (#305). A signed-in person with no company first sees
// a choice screen (set up a company, or ask an admin for an invite). Step 1
// creates the company (idempotent server call); steps 2 to 4 write through the
// normal store/sync path as the owner. Progress is saved in
// organizations.settings.onboarding so a refresh or a second device resumes on
// the same step.
import { endSignIn, initStore, useStore } from '~/composables/useStore'
import { billingAccessState, postOnboardingDestination } from '~/utils/billingAccess'
import { BRAND_SWATCHES, SQUATCHFLOW_BRAND } from '~/utils/brand'
import { LOGO_TYPES, uploadLogo } from '~/utils/logo'
import { purchaseUiAllowed } from '~/utils/nativeApp'
import { composeTerms, starterPack } from '~/utils/starter'
import { defaultSignupTrade, isTrade, normalizeTrade, tradeCopy, type Trade } from '~/utils/trade'
import { clearOnboardingDraft, draftFromHistoryState, onboardingHistoryState, readOnboardingDraft, writeOnboardingDraft, type OnboardingDraft } from '~/utils/onboardingDraft'
import { CONNECT_BUTTON, fetchConnectState, type ConnectState } from '~/utils/stripeConnect'
import type { CatalogItem } from '~/utils/types'

definePageMeta({ layout: false })

const supabase = useSupabaseClient()
const { load, session, signOut } = useSession()
const router = useRouter()
const pendingAppPrompt = useState('pending-app-prompt', () => false)
const route = useRoute()
const config = useRuntimeConfig()
// Never show Stripe Connect or any purchase UI.
const stripeConnect = !!config.public.stripeConnect && purchaseUiAllowed()
const connectState = ref<ConnectState>('not_connected')
const connectBusy = ref(false)

const online = ref(navigator.onLine)
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const step = ref(0) // 0 = "Set up your company" choice, 1 to 4 = wizard
const ready = ref(false) // company exists and the store is open
const TOTAL = 4

const basics = reactive({ name: '', phone: '', email: '', serviceArea: '', brand: SQUATCHFLOW_BRAND as string, trade: (defaultSignupTrade() ?? '') as Trade | '' })
const brandOpen = ref(false)
const logoFile = ref<File | null>(null)
const logoPreview = ref('')
const defaults = reactive({ tax: '', validDays: 30, payment: 'Payment is due when the work is complete', warranty: '' })
const useStarter = ref(true)
const prices = reactive<Record<string, string>>({})

let store: ReturnType<typeof useStore> | null = null as ReturnType<typeof useStore> | null
const catalog = computed<CatalogItem[]>(() => (ready.value && store ? store.state.catalog : []))
const headline = computed(() => starterPack(basics.trade || 'garage_doors').headlineIds.map((id) => catalog.value.find((c) => c.id === id)).filter((c): c is CatalogItem => !!c))
const starterCopy = computed(() => tradeCopy(basics.trade || 'garage_doors'))
const categories = computed(() => [...new Set(catalog.value.map((c) => c.category))])
const termsPreview = computed(() => composeTerms({ payment: defaults.payment, warranty: defaults.warranty, taxPercent: Number(defaults.tax) || null }))
const connectLabel = computed(() => CONNECT_BUTTON[connectState.value])

function openStore() { store = useStore(); ready.value = true }

async function refreshConnect() {
  const { data } = await supabase.auth.getSession()
  if (data.session) connectState.value = await fetchConnectState(data.session.access_token, session.member?.orgId ?? '')
}

onMounted(async () => {
  addEventListener('online', () => (online.value = true))
  addEventListener('offline', () => (online.value = false))
  addEventListener('popstate', onPopState)
  applyDraft(draftFromHistoryState(history.state) ?? readOnboardingDraft())
  const { data } = await supabase.auth.getUser()
  basics.email = data.user?.email ?? ''
  if (!online.value) { loading.value = false; return }
  // Owner resuming: open their company and the step they were on.
  const m = await load()
  endSignIn()
  if (m) {
    await initStore(m)
    const { data: org } = await supabase.from('organizations').select('settings, trade').eq('id', m.orgId).maybeSingle()
    const st = ((org as { settings?: unknown } | null)?.settings ?? {}) as { onboarding?: { step?: number }, businessName?: string, phone?: string, email?: string, serviceArea?: string, brand?: string, salesTaxPercent?: number, validDays?: number, warrantyText?: string }
    Object.assign(basics, { name: st.businessName ?? m.orgName, phone: st.phone ?? '', email: st.email || basics.email, serviceArea: st.serviceArea ?? '', brand: st.brand ?? SQUATCHFLOW_BRAND, trade: normalizeTrade((org as { trade?: string } | null)?.trade ?? m.trade) })
    if (st.salesTaxPercent) defaults.tax = String(st.salesTaxPercent)
    if (st.validDays) defaults.validDays = st.validDays
    defaults.warranty = st.warrantyText ?? ''
    step.value = Math.min(TOTAL, Math.max(2, st.onboarding?.step ?? 2))
    // Back from Stripe (?step=4 and stripe=return|refresh): land on step 4 and re-check status.
    if (route.query.step === '4' || route.query.stripe === 'return' || route.query.stripe === 'refresh') step.value = TOTAL
    openStore()
    if (stripeConnect && step.value === TOTAL) await refreshConnect()
  } else if (session.error) {
    // A removed member is not on a team: say so, never offer a new company.
    const msg = session.error
    await signOut()
    await router.replace({ path: '/login', query: { error: msg } })
    return
  }
  loading.value = false
  if (!ready.value) rememberStep(step.value, 'replace')
})

onBeforeUnmount(() => {
  removeEventListener('popstate', onPopState)
  persistDraft()
})

watch(() => [basics.trade, basics.name, basics.phone, basics.email, basics.serviceArea, step.value], () => persistDraft())

function saveStep(n: number) {
  step.value = n
  rememberStep(n)
  if (!store) return
  store.state.settings.onboarding = { step: n }
  void store.sync.run()
}

/** Hand off to Stripe. The server checks `entry` against an allowlist (#308). */
async function connectStripe() {
  if (connectBusy.value) return
  connectBusy.value = true
  error.value = ''
  try {
    const { data } = await supabase.auth.getSession()
    const r = await $fetch<{ url?: string }>('/api/stripe/connect/onboard', {
      method: 'POST',
      headers: { Authorization: `Bearer ${data.session?.access_token}` },
      body: { orgId: session.member?.orgId, entry: '/onboarding?step=4' },
    })
    if (r.url) location.href = r.url
    else error.value = 'Could not open Stripe. Try again, or set it up in Settings.'
  } catch {
    error.value = 'Could not open Stripe. Try again, or set it up in Settings.'
  } finally {
    connectBusy.value = false
  }
}

function pickLogo(e: Event) {
  const input = e.target as HTMLInputElement
  const f = input.files?.[0]
  input.value = ''
  if (!f) return
  if (!LOGO_TYPES.includes(f.type)) { error.value = 'Choose a PNG, JPEG or WebP image.'; return }
  error.value = ''
  logoFile.value = f
  logoPreview.value = URL.createObjectURL(f)
}

const canStep1 = computed(() => isTrade(basics.trade) && basics.name.trim().length >= 1 && basics.name.trim().length <= 80)
const tradeHint = computed(() => step.value === 1 && !isTrade(basics.trade))

function currentDraft(at = step.value): OnboardingDraft {
  return {
    step: at,
    trade: isTrade(basics.trade) ? basics.trade : '',
    name: basics.name,
    phone: basics.phone,
    email: basics.email,
    serviceArea: basics.serviceArea,
  }
}

function persistDraft(at = step.value) {
  writeOnboardingDraft(currentDraft(at))
}

function applyDraft(draft: OnboardingDraft | null) {
  if (!draft) return
  if (draft.trade) basics.trade = draft.trade
  if (draft.name) basics.name = draft.name
  if (draft.phone) basics.phone = draft.phone
  if (draft.email) basics.email = draft.email
  if (draft.serviceArea) basics.serviceArea = draft.serviceArea
}

function rememberStep(n: number, mode: 'push' | 'replace' = 'push') {
  persistDraft(n)
  if (typeof history === 'undefined') return
  const state = onboardingHistoryState(currentDraft(n))
  if (mode === 'replace') history.replaceState(state, '', location.href)
  else history.pushState(state, '', location.href)
}

function onPopState(event: PopStateEvent) {
  const draft = draftFromHistoryState(event.state) ?? readOnboardingDraft()
  if (!draft) return
  applyDraft(draft)
  // After the company exists, Back stays inside the wizard instead of leaving.
  if (ready.value) {
    step.value = Math.max(2, draft.step || step.value)
    return
  }
  step.value = draft.step
}

// Step 1: create the company. A double tap is ignored while busy, and the
// server returns the same company if it is called twice.
async function createCompany() {
  if (!canStep1.value || busy.value) return
  busy.value = true
  error.value = ''
  try {
    const { data: { session: s } } = await supabase.auth.getSession()
    if (!s) { await router.replace('/signup'); return }
    await $fetch('/api/onboarding/create-org', {
      method: 'POST',
      headers: { Authorization: `Bearer ${s.access_token}` },
      body: { name: basics.name, phone: basics.phone, email: basics.email, serviceArea: basics.serviceArea, starter: true, trade: basics.trade },
    })
    const m = await load()
    endSignIn()
    if (!m) throw new Error('Could not open your company.')
    await initStore(m)
    openStore()
    const st = store!.state.settings
    Object.assign(st, { businessName: basics.name.trim(), phone: basics.phone.trim(), email: basics.email.trim(), serviceArea: basics.serviceArea.trim(), brand: basics.brand })
    if (logoFile.value) {
      try { st.logo = await uploadLogo(supabase, m.orgId, logoFile.value) } catch (e) { error.value = (e as Error).message }
    }
    saveStep(2)
    rememberStep(2)
  } catch (e) {
    const err = e as { statusMessage?: string, data?: { statusMessage?: string }, message?: string }
    error.value = !navigator.onLine ? 'You’re offline. Connect to continue.' : (err.data?.statusMessage || err.statusMessage || err.message || 'Could not create your company. Try again.')
  } finally {
    busy.value = false
  }
}

function applyDefaults() {
  const st = store!.state.settings
  const tax = Number(defaults.tax)
  st.salesTaxPercent = tax > 0 ? tax : undefined
  st.validDays = Math.min(365, Math.max(1, Math.round(Number(defaults.validDays) || 30)))
  st.warrantyText = defaults.warranty.trim() || undefined
  st.terms = termsPreview.value
}
function next() {
  if (step.value === 2) applyDefaults()
  if (step.value === 3) applyPrices()
  saveStep(step.value + 1)
}
// Skip is safe: the prefilled quoting defaults are saved either way.
function skip() {
  if (step.value === 2) applyDefaults()
  saveStep(step.value + 1)
}
function back() { if (step.value > 2) saveStep(step.value - 1) }
async function leave() {
  await signOut()
  await router.replace('/login')
}
/** On step 1 there is nothing to go back to: Back signs out. */
function backOrSignOut() { return step.value === 1 ? leave() : back() }

/** Quick prices for the headline items. Pushed into the starter templates' lines too. */
function applyPrices() {
  if (!store) return
  for (const c of headline.value) {
    const price = Number(prices[c.id])
    if (!(price > 0) || price === c.price) continue
    const clean: CatalogItem = { ...c, price }
    delete clean.starter
    const previous = { ...c }
    const i = store.state.catalog.findIndex((x) => x.id === c.id)
    if (i >= 0) store.state.catalog.splice(i, 1, clean)
    store.syncCatalogItem(clean, false, { previous })
  }
}

/** "Start empty instead": soft-delete starter rows nobody has priced. */
function startEmpty() {
  if (!store) return
  store.state.catalog = store.state.catalog.filter((c) => !(c.starter && !(c.price > 0)))
  store.state.templates = store.state.templates.filter((t) => t.options.some((o) => o.items.some((l) => l.price > 0)))
  useStarter.value = false
}
function useStarterAgain() { useStarter.value = true }

// #239: web card capture (14-day trial) slots in here; native never collects payment.
// A no-op today.
async function afterWizardFinished(orgId: string): Promise<void> {
  void orgId
}

async function finish() {
  if (!store) return
  if (!useStarter.value) startEmpty()
  applyPrices()
  store.state.settings.onboarding = { step: TOTAL, finished: true }
  store.sync.queueOwnerWelcome()
  if (session.member) session.member.wizardUnfinished = false
  await store.sync.run()
  // Fire the welcome from finish itself. The sync-tail retry stays as backup
  // if this POST fails or settings have not landed yet.
  await store.sync.sendOwnerWelcome()
  const orgId = session.member?.orgId ?? ''
  await afterWizardFinished(orgId)
  pendingAppPrompt.value = true
  clearOnboardingDraft()
  const billing = useCompanyBilling()
  const read = orgId ? await billing.read(orgId, true) : { ok: false as const }
  const dest = postOnboardingDestination(billingAccessState(read, orgId ? billing.cached(orgId) : null))
  await router.replace(dest)
}

const pct = computed(() => Math.round((step.value / TOTAL) * 100))
</script>

<template>
  <div class="wiz">
    <header class="top">
      <img src="/icon.svg" alt="" width="36" height="36">
      <strong>{{ step === 0 ? 'SquatchFlow' : 'Set up your company' }}</strong>
      <button v-if="!ready && step !== 1" class="out" data-testid="sign-out" @click="leave">Sign out</button>
    </header>

    <main class="card">
      <p v-if="!online" class="err" role="alert" data-testid="offline">You’re offline. Setup needs an internet connection. Reconnect and this page will continue.</p>
      <p v-else-if="loading" class="muted" role="status">Loading…</p>

      <template v-else>
        <!-- 0: choice, before anything is created -->
        <section v-if="step === 0" data-testid="step-0">
          <h1>Welcome</h1>
          <button type="button" class="btn primary block big" data-testid="start-company" @click="step = 1; rememberStep(1)">Set up your company</button>
          <p class="joining" data-testid="joining-line">
            Joining a team? Ask your owner or admin to invite the email you signed in with<template v-if="basics.email">: <strong>{{ basics.email }}</strong></template>.
          </p>
        </section>

        <template v-else>
          <div class="prog">
            <div class="bar" role="progressbar" :aria-valuenow="step" aria-valuemin="1" :aria-valuemax="TOTAL" :aria-label="`Step ${step} of ${TOTAL}`"><div class="fill" :style="{ width: pct + '%' }" /></div>
            <span class="muted step-of" data-testid="wizard-step">Step {{ step }} of {{ TOTAL }}</span>
          </div>

          <!-- 1: company basics -->
          <form v-if="step === 1" id="step1-form" data-testid="step-1" @submit.prevent="createCompany">
            <h1>Your company</h1>
            <div data-testid="trade-pick">
              <TradePicker v-model="basics.trade" name="trade" />
            </div>
            <label class="field"><span>Business name</span><input v-model="basics.name" class="input" maxlength="80" autocomplete="organization" data-testid="biz-name" :placeholder="basics.trade === 'other' ? 'Acme Home Services' : basics.trade === 'garage_doors' ? 'Acme Garage Doors' : 'Your company name'"></label>
            <label class="field"><span>Phone</span><input v-model="basics.phone" class="input" type="tel" inputmode="tel" autocomplete="tel" data-testid="biz-phone"></label>
            <label class="field"><span>Email</span><input v-model="basics.email" class="input" type="email" inputmode="email" autocomplete="email"></label>
            <button type="button" class="link disclose" :aria-expanded="brandOpen" aria-controls="brand-more" data-testid="brand-toggle" @click="brandOpen = !brandOpen">
              Add logo and brand color <UIcon :name="brandOpen ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-4" aria-hidden="true" />
            </button>
            <div v-show="brandOpen" id="brand-more" class="more">
              <label class="field"><span>City / service area</span><input v-model="basics.serviceArea" class="input" maxlength="80" placeholder="Dallas and surrounding areas"></label>
              <div class="field">
                <span>Brand color</span>
                <div class="swatches">
                  <button v-for="b in BRAND_SWATCHES" :key="b.key" type="button" class="sw" :class="{ on: basics.brand === b.key }" :aria-pressed="basics.brand === b.key" :aria-label="b.label" :style="{ background: `var(--color-${b.scale}-${b.light})` }" @click="basics.brand = b.key" />
                </div>
              </div>
              <div class="field">
                <span>Logo (optional)</span>
                <label class="btn soft block pick">
                  {{ logoFile ? logoFile.name : 'Choose an image' }}
                  <input type="file" accept="image/png,image/jpeg,image/webp" hidden @change="pickLogo">
                </label>
                <img v-if="logoPreview" :src="logoPreview" alt="Logo preview" class="logo-prev">
              </div>
            </div>
          </form>

          <!-- 2: quoting defaults -->
          <section v-else-if="step === 2" data-testid="step-2">
            <h1>Quoting defaults</h1>
            <label class="field"><span>Sales tax % (optional)</span><input v-model="defaults.tax" class="input" inputmode="decimal" placeholder="8.25"></label>
            <label class="field"><span>Quotes are valid for (days)</span><input v-model.number="defaults.validDays" class="input" type="number" inputmode="numeric" min="1" max="365"></label>
            <label class="field"><span>Payment terms</span><input v-model="defaults.payment" class="input" maxlength="200"></label>
            <label class="field"><span>Warranty (optional)</span><textarea v-model="defaults.warranty" class="input" rows="2" maxlength="300" placeholder="1-year parts and labor warranty" /></label>
            <div class="preview" data-testid="terms-preview">
              <div class="pv-k">How it reads on a quote</div>
              <p>{{ termsPreview || 'Your terms will show here.' }}</p>
              <p class="muted">This quote is valid for {{ defaults.validDays || 30 }} days.</p>
            </div>
          </section>

          <!-- 3: starter pricebook -->
          <section v-else-if="step === 3" data-testid="step-3">
            <h1>Your pricebook</h1>
            <label class="check"><input v-model="useStarter" type="checkbox" data-testid="use-starter" @change="useStarter ? null : startEmpty()"> <span>{{ starterCopy.starterCheckbox }}</span></label>
            <template v-if="useStarter">
              <p class="muted">{{ starterCopy.starterBlurb(catalog.length, store?.state.templates.length ?? 0) }}</p>
              <div class="prices">
                <label v-for="c in headline" :key="c.id" class="prow">
                  <span>{{ c.name }}</span>
                  <span class="money"><b>$</b><input v-model="prices[c.id]" class="input" inputmode="decimal" :aria-label="`Price for ${c.name}`" :data-testid="`price-${c.id}`" placeholder="0"></span>
                </label>
              </div>
            </template>
            <template v-else>
              <p class="muted">Your pricebook starts empty. Add items any time in Pricebook.</p>
              <button type="button" class="btn ghost" @click="useStarterAgain">Use the starter pricebook after all</button>
            </template>
          </section>

          <!-- 4: online payments -->
          <section v-else data-testid="step-4">
            <h1>Online payments</h1>
            <template v-if="stripeConnect">
              <p>Connect Stripe to take card payments on quotes and invoices.</p>
              <p v-if="connectState === 'ready'" class="muted" data-testid="connect-ready">Stripe is connected and ready for card payments.</p>
              <p v-else-if="connectState === 'restricted'" class="muted" data-testid="connect-restricted">Stripe needs more information before you can take payments.</p>
              <NuxtLink v-if="connectState === 'ready'" to="/settings" class="btn soft block" data-testid="connect-stripe">{{ connectLabel }}</NuxtLink>
              <button v-else type="button" class="btn soft block" :disabled="connectBusy" data-testid="connect-stripe" @click="connectStripe">{{ connectBusy ? 'Opening…' : connectLabel }}</button>
            </template>
            <p v-else class="muted" data-testid="payments-later">Set up card payments in Settings later.</p>
            <p class="muted">You can change everything you entered here in Settings.</p>
          </section>

          <p v-if="error" class="err" role="alert">{{ error }}</p>
          <p v-if="tradeHint" class="hint" data-testid="choose-trade-hint">Choose one to continue.</p>

          <div class="nav">
            <button type="button" class="btn ghost" :disabled="step === 2" data-testid="back" @click="backOrSignOut">{{ step === 1 ? 'Sign out' : 'Back' }}</button>
            <template v-if="step === 1">
              <button type="submit" form="step1-form" class="btn primary" :disabled="!canStep1 || busy" data-testid="step1-next">{{ busy ? 'Creating…' : 'Next' }}</button>
            </template>
            <template v-else-if="step < TOTAL">
              <button type="button" class="btn ghost" data-testid="skip" @click="skip">Skip</button>
              <button type="button" class="btn primary" data-testid="next" @click="next">Next</button>
            </template>
            <button v-else type="button" class="btn primary grow" data-testid="finish" @click="finish">Finish &amp; go to Today</button>
          </div>
          <p v-if="step === TOTAL" class="skip-row"><button type="button" class="link" data-testid="skip" @click="finish">Skip</button></p>
        </template>
      </template>
    </main>
  </div>
</template>

<style scoped>
.wiz { min-height: 100dvh; padding: calc(var(--safe-top) + 12px) 16px calc(var(--safe-bottom) + 24px); background: var(--bg); }
.top { display: flex; align-items: center; gap: 10px; max-width: 520px; margin: 0 auto 12px; }
.top img { border-radius: 8px; }
.out { margin-left: auto; min-height: 44px; min-width: 44px; padding: 0 8px; color: var(--ink-3); }
.card { max-width: 520px; margin: 0 auto; background: var(--color-surface); border: 1px solid var(--line); border-radius: 20px; padding: 20px 18px; display: grid; gap: 14px; }
h1 { font-size: var(--qm-text-2xl); font-weight: 800; margin: 0 0 4px; }
form, section { display: grid; gap: 14px; }
.prog { display: flex; align-items: center; gap: 12px; }
.bar { flex: 1; height: 8px; border-radius: 99px; background: var(--navy-soft); overflow: hidden; }
.fill { height: 100%; background: var(--ui-primary); transition: width .2s; }
.step-of { white-space: nowrap; font-size: var(--qm-text-sm); font-weight: 600; }
@media (prefers-reduced-motion: reduce) { .fill { transition: none; } }
.field > span { display: block; font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-2); margin: 0 0 6px 2px; }
.input { min-height: 48px; width: 100%; font-size: 16px; }
.big { min-height: 52px; font-size: var(--qm-text-lg); }
.joining { margin: 0; color: var(--ink-2); line-height: 1.45; overflow-wrap: anywhere; }
.disclose { display: inline-flex; align-items: center; gap: 6px; justify-self: start; text-decoration: none; font-weight: 600; color: var(--ui-primary); }
.more { display: grid; gap: 14px; }
.swatches { display: flex; flex-wrap: wrap; gap: 4px; }
.sw { width: 44px; height: 44px; border-radius: 50%; border: 3px solid transparent; background-clip: padding-box; outline: 1px solid var(--line); }
.sw.on { border-color: var(--ink); }
.pick { cursor: pointer; min-height: 48px; }
.logo-prev { max-height: 64px; margin-top: 8px; border-radius: 8px; }
.check { display: flex; gap: 12px; align-items: center; min-height: 48px; font-weight: 600; }
.check input { width: 24px; height: 24px; }
.prices { display: grid; gap: 8px; }
.prow { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 48px; }
.prow > span:first-child { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
.money { display: flex; align-items: center; gap: 4px; width: 120px; }
.money .input { text-align: right; }
.preview { border: 1px dashed var(--line); border-radius: 12px; padding: 12px 14px; background: var(--bg); }
.preview p { margin: 4px 0 0; line-height: 1.45; }
.pv-k { font-size: var(--qm-text-sm); font-weight: 700; color: var(--ink-3); text-transform: uppercase; letter-spacing: .04em; }
/* Sticky above the keyboard and the home-indicator safe area. */
.nav { position: sticky; bottom: 0; display: flex; gap: 8px; align-items: center; margin: 0 -18px -20px; padding: 10px 18px calc(var(--safe-bottom) + 10px); background: var(--color-surface); border-top: 1px solid var(--line); border-radius: 0 0 20px 20px; }
.nav .btn { min-height: 48px; }
.nav .primary { margin-left: auto; }
.hint { margin: 0; font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-2); }
.nav .grow { flex: 1; margin-left: 0; }
.skip-row { text-align: center; margin: 0; padding-bottom: 8px; }
.link { min-height: 44px; min-width: 44px; color: var(--ink-3); text-decoration: underline; }
.err { margin: 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; line-height: 1.4; }
</style>
