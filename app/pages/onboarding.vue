<script setup lang="ts">
// Self-serve setup wizard (#305). Step 1 creates the company (idempotent
// server call); steps 2 to 4 write through the normal store/sync path as the
// owner. Progress is saved in organizations.settings.onboarding so a refresh
// or a second device resumes on the same step.
import { endSignIn, initStore, useStore } from '~/composables/useStore'
import { BRAND_SWATCHES, DEFAULT_BRAND } from '~/utils/brand'
import { LOGO_TYPES, uploadLogo } from '~/utils/logo'
import { HEADLINE_IDS, composeTerms } from '~/utils/starter'
import type { CatalogItem } from '~/utils/types'

definePageMeta({ layout: false })

const supabase = useSupabaseClient()
const { load, session, signOut } = useSession()
const router = useRouter()
const config = useRuntimeConfig()
const stripeConnect = !!config.public.stripeConnect

const online = ref(navigator.onLine)
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const step = ref(1)
const ready = ref(false) // company exists and the store is open
const TOTAL = 4

const basics = reactive({ name: '', phone: '', email: '', serviceArea: '', brand: DEFAULT_BRAND as string })
const logoFile = ref<File | null>(null)
const logoPreview = ref('')
const defaults = reactive({ tax: '', validDays: 30, payment: 'Payment is due when the work is complete', warranty: '' })
const useStarter = ref(true)
const prices = reactive<Record<string, string>>({})

let store: ReturnType<typeof useStore> | null = null as ReturnType<typeof useStore> | null
const catalog = computed<CatalogItem[]>(() => (ready.value && store ? store.state.catalog : []))
const headline = computed(() => HEADLINE_IDS.map((id) => catalog.value.find((c) => c.id === id)).filter((c): c is CatalogItem => !!c))
const categories = computed(() => [...new Set(catalog.value.map((c) => c.category))])
const termsPreview = computed(() => composeTerms({ payment: defaults.payment, warranty: defaults.warranty, taxPercent: Number(defaults.tax) || null }))

function openStore() { store = useStore(); ready.value = true }

onMounted(async () => {
  addEventListener('online', () => (online.value = true))
  addEventListener('offline', () => (online.value = false))
  const { data } = await supabase.auth.getUser()
  basics.email = data.user?.email ?? ''
  if (!online.value) { loading.value = false; return }
  // Owner resuming: open their company and the step they were on.
  const m = await load()
  endSignIn()
  if (m) {
    await initStore(m)
    const { data: org } = await supabase.from('organizations').select('settings').eq('id', m.orgId).maybeSingle()
    const st = ((org as { settings?: unknown } | null)?.settings ?? {}) as { onboarding?: { step?: number }, businessName?: string, phone?: string, email?: string, serviceArea?: string, brand?: string, salesTaxPercent?: number, validDays?: number, warrantyText?: string }
    Object.assign(basics, { name: st.businessName ?? m.orgName, phone: st.phone ?? '', email: st.email || basics.email, serviceArea: st.serviceArea ?? '', brand: st.brand ?? DEFAULT_BRAND })
    if (st.salesTaxPercent) defaults.tax = String(st.salesTaxPercent)
    if (st.validDays) defaults.validDays = st.validDays
    defaults.warranty = st.warrantyText ?? ''
    step.value = Math.min(TOTAL, Math.max(2, st.onboarding?.step ?? 2))
    openStore()
  }
  loading.value = false
})

function saveStep(n: number) {
  step.value = n
  if (!store) return
  store.state.settings.onboarding = { step: n }
  void store.sync.run()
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

const canStep1 = computed(() => basics.name.trim().length >= 1 && basics.name.trim().length <= 80)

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
      body: { name: basics.name, phone: basics.phone, email: basics.email, serviceArea: basics.serviceArea, starter: true },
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
function skip() { saveStep(step.value + 1) }
function back() { if (step.value > 2) saveStep(step.value - 1) }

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

async function finish() {
  if (!store) return
  if (!useStarter.value) startEmpty()
  applyPrices()
  store.state.settings.onboarding = { step: TOTAL, finished: true }
  if (session.member) session.member.wizardUnfinished = false
  await store.sync.run()
  await router.replace('/')
}

const pct = computed(() => Math.round((step.value / TOTAL) * 100))
</script>

<template>
  <div class="wiz">
    <header class="top">
      <img src="/icon.svg" alt="" width="36" height="36">
      <strong>Set up your company</strong>
      <button v-if="!ready" class="out" @click="signOut().then(() => router.replace('/login'))">Sign out</button>
    </header>

    <main class="card">
      <p v-if="!online" class="err" role="alert" data-testid="offline">You’re offline. Setup needs an internet connection. Reconnect and this page will continue.</p>
      <p v-else-if="loading" class="muted" role="status">Loading…</p>

      <template v-else>
        <div class="prog" role="progressbar" :aria-valuenow="step" aria-valuemin="1" :aria-valuemax="TOTAL" :aria-label="`Step ${step} of ${TOTAL}`">
          <div class="bar"><div class="fill" :style="{ width: pct + '%' }" /></div>
          <span class="muted" data-testid="wizard-step">Step {{ step }} of {{ TOTAL }}</span>
        </div>

        <!-- 1: company basics -->
        <form v-if="step === 1" data-testid="step-1" @submit.prevent="createCompany">
          <h1>Your company</h1>
          <label class="field"><span>Business name</span><input v-model="basics.name" class="input" maxlength="80" autocomplete="organization" data-testid="biz-name" placeholder="Acme Garage Doors"></label>
          <label class="field"><span>Phone</span><input v-model="basics.phone" class="input" type="tel" inputmode="tel" autocomplete="tel" data-testid="biz-phone"></label>
          <label class="field"><span>Email</span><input v-model="basics.email" class="input" type="email" inputmode="email" autocomplete="email"></label>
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
          <button class="btn primary block big" :disabled="!canStep1 || busy" data-testid="step1-next">{{ busy ? 'Creating…' : 'Next' }}</button>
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
          <label class="check"><input v-model="useStarter" type="checkbox" data-testid="use-starter" @change="useStarter ? null : startEmpty()"> <span>Start with the garage-door starter pricebook</span></label>
          <template v-if="useStarter">
            <p class="muted">{{ catalog.length }} items in {{ categories.join(', ') }}, plus two Good / Better / Best templates. Prices are blank so nothing is made up. Set your main prices now, or later.</p>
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
            <NuxtLink to="/settings" class="btn soft block" data-testid="connect-stripe">Connect Stripe</NuxtLink>
          </template>
          <p v-else class="muted" data-testid="payments-later">Set up card payments in Settings later.</p>
          <p class="muted">You can change everything you entered here in Settings.</p>
        </section>

        <div v-if="step > 1" class="nav">
          <button type="button" class="btn ghost" :disabled="step === 2" @click="back">Back</button>
          <button v-if="step < TOTAL" type="button" class="btn ghost" data-testid="skip" @click="skip">Skip</button>
          <button v-if="step < TOTAL" type="button" class="btn primary" data-testid="next" @click="next">Next</button>
          <template v-else>
            <button type="button" class="btn primary grow" data-testid="finish" @click="finish">Finish &amp; go to Today</button>
          </template>
        </div>
        <p v-if="step === TOTAL" class="skip-row"><button type="button" class="link" data-testid="skip" @click="finish">Skip</button></p>
        <p v-if="error" class="err" role="alert">{{ error }}</p>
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
.prog { display: grid; gap: 6px; }
.bar { height: 8px; border-radius: 99px; background: var(--navy-soft); overflow: hidden; }
.fill { height: 100%; background: var(--ui-primary); transition: width .2s; }
.field > span { display: block; font-size: var(--qm-text-sm); font-weight: 600; color: var(--ink-2); margin: 0 0 6px 2px; }
.input { min-height: 48px; width: 100%; }
.big { min-height: 52px; font-size: var(--qm-text-lg); }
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
.nav { display: flex; gap: 8px; align-items: center; }
.nav .btn { min-height: 48px; }
.nav .primary { margin-left: auto; }
.nav .grow { flex: 1; margin-left: 0; }
.skip-row { text-align: center; margin: 0; }
.link { min-height: 44px; min-width: 44px; color: var(--ink-3); text-decoration: underline; }
.err { margin: 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--red-soft); color: var(--red); font-weight: 600; line-height: 1.4; }
</style>
