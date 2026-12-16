<script setup lang="ts">
// The customer's pay link: https://<app>/pay/<token>. No account needed.
// Pay sends them to Stripe's checkout. Coming back here proves nothing: the
// invoice only turns Paid when Stripe tells our server (webhook), so after a
// payment this page waits for that and shows it.
import { money } from '~/utils/helpers'
import { applyBrand } from '~/utils/brand'
import { customerMethodPhrase, customerPayState, round2 } from '~/utils/payments'
import { callUrl } from '~/utils/phone'

definePageMeta({ layout: false, colorMode: 'light' })
interface PublicInvoice {
  number: number
  status: 'unpaid' | 'partial' | 'paid'
  createdAt: string
  description: string
  customer: { name: string, address: string }
  items: Array<{ name: string, description?: string, qty: number, price: number }>
  total: number
  deposit: { amount: number, due: number } | null
  paidTotal: number
  balance: number
  payments: Array<{ amount: number, at: string, method?: string | null }>
  paid: { method?: string | null, amount: number, at: string } | null
}
interface Resp { invoice: PublicInvoice, business: { name: string, phone: string, email: string, website: string, brand?: string, logo?: string }, canPayOnline: boolean, testMode: boolean }

const route = useRoute()
const token = String(route.params.token)
const data = ref<Resp | null>(null)
const failed = ref('')
const busy = ref(false)
const error = ref('')
// Back from Stripe after paying: wait for the webhook to confirm.
const confirming = ref(route.query.paid === '1')
/** Stripe says this checkout was paid; our webhook just hasn't landed yet. */
const stripePaid = ref(false)
/** Our webhook has recorded this exact checkout on the invoice. */
const recorded = ref(false)
const slow = ref(false)
const sessionId = String(route.query.session_id ?? '')
const canceled = ref(route.query.canceled === '1')

async function load() {
  const r = await $fetch<Resp>(`/api/public/pay/${encodeURIComponent(token)}`)
  data.value = r
  applyBrand(r.business.brand)
  useHead({ title: `Invoice INV-${r.invoice.number} · ${r.business.name}` })
  return r
}
let poll: ReturnType<typeof setTimeout> | undefined
onMounted(async () => {
  try {
    await load()
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode
    failed.value = status === 410 ? 'This invoice is no longer available.' : status === 404 ? 'We couldn’t find this invoice. Check the link, or ask for it to be sent again.' : 'This invoice didn’t load. Check your connection and try again.'
    return
  }
  if (data.value!.invoice.deposit?.due && data.value!.invoice.deposit.due > 0 && data.value!.invoice.status !== 'paid') choice.value = 'deposit'
  if (confirming.value) waitForPayment(Date.now())
})
onBeforeUnmount(() => clearTimeout(poll))
async function checkStripe() {
  if (!sessionId || stripePaid.value) return
  try {
    const r = await $fetch<{ stripePaid: boolean, recorded: boolean }>(`/api/public/pay/${encodeURIComponent(token)}/session`, { query: { id: sessionId } })
    stripePaid.value = r.stripePaid
    recorded.value = r.recorded
  } catch { /* try again next round */ }
}
/**
 * Keep checking until the invoice shows Paid. Stripe's notification usually
 * lands in seconds but can take a minute or two. While Stripe says this
 * checkout was paid, Pay is never offered again, however long it takes.
 */
async function waitForPayment(started: number) {
  // The webhook has applied this checkout: show the result, paid in full or
  // part paid (a deposit leaves a balance).
  if (recorded.value || data.value?.invoice.status === 'paid') { confirming.value = false; return }
  const waited = Date.now() - started
  if (waited < 120_000 || waited % 30_000 < 5000) await checkStripe() // ask Stripe every round for 2 minutes, then every ~30s
  slow.value = waited > 20_000
  // Not confirmed by Stripe after 2 minutes (e.g. someone opened the return
  // address by hand): stop waiting and show the invoice as it is.
  if (!stripePaid.value && waited > 120_000) { confirming.value = false; return }
  const every = waited < 60_000 ? 2000 : 5000
  poll = setTimeout(async () => { try { await load() } catch { /* keep trying */ } waitForPayment(started) }, every)
}

const choice = ref<'deposit' | 'balance' | 'custom'>('balance')
const custom = ref<number | string>('')
const amountToPay = computed(() => {
  const inv = data.value?.invoice
  if (!inv) return 0
  if (choice.value === 'deposit' && inv.deposit) return Math.min(inv.deposit.due, inv.balance)
  if (choice.value === 'custom') return Math.round((Number(custom.value) || 0) * 100) / 100
  return inv.balance
})
const amountOk = computed(() => amountToPay.value >= 0.5 && amountToPay.value <= (data.value?.invoice.balance ?? 0) + 0.005)
async function pay() {
  if (!amountOk.value) { error.value = `Enter an amount between $0.50 and ${money(data.value?.invoice.balance ?? 0)}.`; return }
  busy.value = true
  error.value = ''
  try {
    const kind = choice.value === 'custom' ? 'custom' : choice.value
    const r = await $fetch<{ url: string }>(`/api/public/pay/${encodeURIComponent(token)}/checkout`, { method: 'POST', body: { amount: amountToPay.value, kind } })
    location.href = r.url
  } catch (e) {
    const err = e as { data?: { statusMessage?: string }, statusCode?: number }
    error.value = err.data?.statusMessage || (navigator.onLine ? 'Card payment didn’t start. Please try again.' : 'You’re offline. Connect and try again.')
    if (err.statusCode === 409) await load().catch(() => {})
    busy.value = false
  }
}
const fmt = (iso: string) => iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : ''
const tel = computed(() => callUrl(data.value?.business.phone ?? ''))
function siteHref(site?: string) {
  const s = (site ?? '').trim()
  if (!s || /^\s*javascript:/i.test(s)) return ''
  return /^https?:\/\//i.test(s) ? s : `https://${s}`
}
/** Paid / part paid / unpaid from the payment rows. A stored "paid" flag with
 *  no rows still shows a receipt, and never a provider name. */
const view = computed(() => {
  const inv = data.value?.invoice
  if (!inv) return null
  const derived = customerPayState(inv.total, inv.payments)
  if (derived.status === 'paid' || inv.status !== 'paid') return derived
  return {
    status: 'paid' as const,
    paid: round2(inv.paid?.amount || inv.total),
    balance: 0,
    stillDue: null,
    paidSoFar: null,
    method: customerMethodPhrase([inv.paid?.method]),
    paidAt: inv.paid?.at || '',
  }
})
</script>

<template>
  <div class="pay-doc">
    <template v-if="data">
      <header class="hero">
        <div class="wrap biz-row">
          <span v-if="data.business.logo" class="logo-tile"><img :src="data.business.logo" :alt="`${data.business.name} logo`" data-testid="pay-logo"></span>
          <div style="min-width:0">
            <div class="biz">{{ data.business.name }}</div>
            <div v-if="data.business.phone || data.business.website" class="muted-l">
              <a v-if="tel" :href="tel">{{ data.business.phone }}</a><template v-if="tel && siteHref(data.business.website)"> · </template><a v-if="siteHref(data.business.website)" :href="siteHref(data.business.website)" target="_blank" rel="noopener noreferrer">{{ data.business.website }}</a>
            </div>
          </div>
        </div>
      </header>
      <main class="wrap">
        <div v-if="data.testMode" class="test-flag" role="note">Test mode: no real money moves. Use card 4242 4242 4242 4242.</div>
        <section class="card inv">
          <div class="row">
            <div>
              <div class="label">Invoice</div>
              <h1>INV-{{ data.invoice.number }}</h1>
            </div>
            <span class="spacer" />
            <span v-if="view?.status !== 'paid'" class="badge" :class="view?.status" data-testid="pay-status">{{ view?.status === 'partial' ? 'Part paid' : 'Due' }}</span>
          </div>
          <div class="meta">
            <div><strong>{{ data.invoice.customer.name }}</strong></div>
            <div v-if="data.invoice.customer.address" class="muted">{{ data.invoice.customer.address }}</div>
            <div class="muted">{{ fmt(data.invoice.createdAt) }}</div>
          </div>
          <p v-if="data.invoice.description" class="desc">{{ data.invoice.description }}</p>
          <table v-if="view?.status !== 'paid'" class="items">
            <tr v-for="(it, i) in data.invoice.items" :key="i">
              <td colspan="2">{{ it.name }}<span v-if="it.qty !== 1" class="muted"> × {{ it.qty }}</span><div v-if="it.description" class="muted small">{{ it.description }}</div></td>
            </tr>
            <tr class="total"><td>Total</td><td class="num" data-testid="pay-total">{{ money(data.invoice.total) }}</td></tr>
          </table>
          <p v-if="data.invoice.deposit && view?.status !== 'paid'" class="deposit-line">
            Deposit requested: <strong>{{ money(data.invoice.deposit.amount) }}</strong><template v-if="data.invoice.deposit.due > 0"> ({{ money(data.invoice.deposit.due) }} still due)</template>
          </p>

          <!-- Paid in full: a receipt. No way to pay again, and no per-line prices. -->
          <div v-if="view?.status === 'paid'" class="paid-receipt" role="status" data-testid="pay-receipt">
            <svg class="check-svg" viewBox="0 0 72 72" aria-hidden="true">
              <circle class="check-ring" cx="36" cy="36" r="33" />
              <path class="check-mark" d="M22 37.5 31.5 47 50.5 26" />
            </svg>
            <h2 class="paid-headline">Paid in full</h2>
            <p class="paid-amount" data-testid="pay-paid-amount">{{ money(view.paid) }}</p>
            <p class="thanks">Thank you.</p>
            <dl class="receipt">
              <div class="receipt-row"><dt>Invoice</dt><dd>INV-{{ data.invoice.number }}</dd></div>
              <div v-if="view.method" class="receipt-row"><dt>Method</dt><dd data-testid="pay-method">{{ view.method }}</dd></div>
              <div v-if="view.paidAt" class="receipt-row"><dt>Date</dt><dd data-testid="pay-date">{{ fmt(view.paidAt) }}</dd></div>
              <div class="receipt-row"><dt>From</dt><dd data-testid="pay-from">{{ data.business.name }}</dd></div>
            </dl>
            <p v-if="data.invoice.items.length" class="work-label">Work done</p>
            <ul v-if="data.invoice.items.length" class="work">
              <li v-for="(it, i) in data.invoice.items" :key="i">{{ it.name }}<span v-if="it.qty !== 1" class="muted"> × {{ it.qty }}</span><div v-if="it.description" class="muted small">{{ it.description }}</div></li>
            </ul>
          </div>
          <div v-else-if="confirming" class="confirming" role="status" data-testid="pay-confirming">
            <span class="spin" aria-hidden="true" />
            <span>
              <strong v-if="stripePaid">Payment received. Finishing up…</strong>
              <template v-else>Confirming your payment…</template>
              <span v-if="slow" class="small" style="display:block;font-weight:600;margin-top:2px">This can take a minute. No need to pay again; you can close this page.</span>
            </span>
          </div>
          <template v-else>
            <div v-if="view?.status === 'partial'" class="part-paid" data-testid="pay-part">
              <p class="still-label">Still due</p>
              <p class="still-amount" data-testid="pay-still-due">{{ view.stillDue }}</p>
              <p class="so-far">{{ view.paidSoFar }}</p>
            </div>
            <p v-if="canceled" class="note">Payment canceled. You haven’t been charged.</p>
            <p v-if="route.query.paid === '1'" class="note">We couldn’t confirm a payment yet. If you were charged, there’s no need to pay again; call us and we’ll check.</p>
            <div v-if="data.canPayOnline && data.invoice.deposit && data.invoice.deposit.due > 0" class="choices" role="radiogroup" aria-label="How much to pay">
              <button type="button" role="radio" :aria-checked="choice === 'deposit'" class="choice" :class="{ on: choice === 'deposit' }" @click="choice = 'deposit'">
                Pay deposit<strong>{{ money(Math.min(data.invoice.deposit.due, data.invoice.balance)) }}</strong>
              </button>
              <button type="button" role="radio" :aria-checked="choice === 'balance'" class="choice" :class="{ on: choice === 'balance' }" @click="choice = 'balance'">
                Pay in full<strong>{{ money(data.invoice.balance) }}</strong>
              </button>
              <button type="button" role="radio" :aria-checked="choice === 'custom'" class="choice" :class="{ on: choice === 'custom' }" @click="choice = 'custom'">
                Another amount<strong>You choose</strong>
              </button>
            </div>
            <label v-if="data.canPayOnline && choice === 'custom'" class="custom-amt"><span>Amount to pay</span><input v-model="custom" class="input" type="number" inputmode="decimal" min="0.50" step="0.01" :max="data.invoice.balance" aria-label="Amount to pay"></label>
            <button v-if="data.canPayOnline" class="btn green block pay-btn" :disabled="busy || !amountOk" @click="pay">{{ busy ? 'Opening secure checkout…' : `Pay ${money(amountToPay)}` }}</button>
            <p v-else class="note" data-testid="pay-unavailable">Online card payments aren’t available for this company yet. Please call <a :href="tel">{{ data.business.phone }}</a>.</p>
            <p v-if="error" class="err" role="alert">{{ error }}</p>
            <p v-if="data.canPayOnline" class="secure muted small">Secure card payment. We never see your card number.</p>
          </template>
        </section>
        <p class="foot muted small">Questions? Call <a :href="tel">{{ data.business.phone }}</a><template v-if="data.business.email"> or email <a :href="`mailto:${data.business.email}`">{{ data.business.email }}</a></template>.</p>
      </main>
    </template>
    <div v-else-if="failed" class="page empty" style="padding-top:80px"><h2>{{ failed }}</h2></div>
    <div v-else class="page empty" style="padding-top:30vh"><p class="muted">Loading your invoice…</p></div>
  </div>
</template>

<style scoped>
.pay-doc { min-height: 100vh; background: var(--bg); padding-bottom: calc(var(--safe-bottom) + 40px); }
.wrap { max-width: 640px; margin: 0 auto; padding: 0 16px; }
.hero { background: var(--brand-band, var(--navy)); color: #fff; padding: calc(var(--safe-top) + 26px) 0 64px; }
.biz { font-size: var(--qm-text-2xl); font-weight: 800; min-width: 0; overflow-wrap: anywhere; }
.biz-row { display: flex; align-items: center; gap: 14px; }
.logo-tile { flex: 0 0 auto; height: 56px; min-width: 56px; max-width: 150px; padding: 6px; border-radius: var(--qm-radius-md); background: #fff; display: grid; place-items: center; box-shadow: 0 1px 2px rgba(0, 0, 0, .18); }
.logo-tile img { max-height: 44px; max-width: 138px; object-fit: contain; display: block; }
.muted-l, .muted-l a { color: #fff; font-size: var(--text-md); margin-top: 4px; overflow-wrap: anywhere; }
.muted-l a { text-decoration: underline; text-underline-offset: 2px; }
.test-flag { margin: -44px 0 12px; position: relative; padding: 8px 12px; border-radius: var(--qm-radius-md); background: var(--gold-soft); color: var(--gold-ink); font-size: var(--qm-text-sm); font-weight: 700; }
.inv { padding: 22px; margin-top: -44px; position: relative; }
.test-flag + .inv { margin-top: 0; }
.label { font-size: var(--qm-text-xs); font-weight: 800; letter-spacing: .09em; text-transform: uppercase; color: var(--ink-3); }
h1 { font-size: var(--qm-text-3xl); font-weight: 800; letter-spacing: -.02em; color: var(--navy); }
.badge { display: inline-flex; align-items: center; gap: 6px; min-height: 32px; padding: 6px 14px; border-radius: var(--radius-full); font-weight: 800; font-size: var(--text-body); background: var(--gold-soft); color: var(--gold-ink); }
.badge-ico { width: 16px; height: 16px; flex: 0 0 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.badge.paid { background: var(--green-soft); color: var(--green); }
.meta { margin: 14px 0; display: grid; gap: 2px; }
.desc { margin: 0 0 10px; color: var(--ink-2); }
.items { width: 100%; border-collapse: collapse; font-size: var(--text-body); }
.items td { padding: 10px 0; border-top: 1px solid var(--line-2); vertical-align: top; }
.items .num { text-align: right; white-space: nowrap; padding-left: 12px; font-variant-numeric: tabular-nums; }
.items .total td { border-top: 2px solid var(--navy); font-weight: 800; font-size: var(--qm-text-xl); padding-top: 14px; }
.small { font-size: var(--text-md); }
.deposit-line { margin: 12px 0 0; padding: 10px 12px; border-radius: var(--qm-radius-md); background: var(--gold-soft); color: var(--gold-ink); }
.choices { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; margin-top: 18px; }
.choice { min-height: 68px; border-radius: var(--qm-radius-lg); border: 2px solid var(--line); background: var(--color-surface); font-weight: 700; color: var(--ink-2); display: grid; gap: 2px; align-content: center; }
.choice strong { font-size: var(--qm-text-lg); color: var(--navy); }
.choice.on { border-color: var(--green); background: var(--green-soft); }
.choice.on strong { color: var(--green); }
.custom-amt { display: block; margin-top: 12px; }
.custom-amt span { display: block; font-size: var(--qm-text-sm); font-weight: 700; margin-bottom: 6px; }
.pay-btn { margin-top: 20px; min-height: 60px; font-size: var(--qm-text-xl); font-weight: 800; border-radius: var(--qm-radius-lg); }
.pay-btn:disabled { opacity: .7; }
.paid-receipt { margin-top: 22px; display: flex; flex-direction: column; align-items: center; text-align: center; }
.check-svg { width: 72px; height: 72px; display: block; transform-origin: center; }
.check-ring { fill: var(--green); stroke: none; }
.check-mark { fill: none; stroke: #fff; stroke-width: 4; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 46; stroke-dashoffset: 0; }
.paid-headline { margin: 14px 0 0; font-size: var(--qm-text-2xl); font-weight: 800; letter-spacing: -.02em; color: var(--green); text-wrap: balance; }
.paid-amount { margin: 6px 0 0; font-size: clamp(32px, 10vw, 40px); font-weight: 800; letter-spacing: -.03em; line-height: 1.05; color: var(--ink); font-variant-numeric: tabular-nums; }
.thanks { margin: 8px 0 0; color: var(--ink-2); font-size: var(--text-body); }
.receipt { width: 100%; margin: 22px 0 0; padding: 0; text-align: left; border-top: 1px solid var(--line); }
.receipt-row { display: flex; justify-content: space-between; align-items: baseline; gap: 16px; min-height: 44px; padding: 10px 0; border-bottom: 1px solid var(--line-2); }
.receipt dt { flex: 0 0 auto; color: var(--ink-3); font-weight: 600; font-size: var(--text-md); }
.receipt dd { margin: 0; min-width: 0; font-weight: 700; color: var(--ink); text-align: right; overflow-wrap: anywhere; }
.part-paid { margin: 16px 0 0; text-align: left; }
.still-label { margin: 0; font-size: var(--text-md); font-weight: 700; color: var(--ink-2); }
.still-amount { margin: 2px 0 0; font-size: clamp(32px, 10vw, 40px); font-weight: 800; letter-spacing: -.03em; line-height: 1.05; color: var(--ink); font-variant-numeric: tabular-nums; }
.so-far { margin: 6px 0 0; font-size: var(--text-md); font-weight: 600; color: var(--ink-2); font-variant-numeric: tabular-nums; }
.work-label { width: 100%; margin: 18px 0 0; text-align: left; font-size: var(--text-md); font-weight: 700; color: var(--ink-3); }
.work { width: 100%; margin: 0; padding: 0; list-style: none; text-align: left; border-top: 1px solid var(--line); }
.work li { padding: 10px 0; border-bottom: 1px solid var(--line-2); color: var(--ink-2); }
.confirming { margin-top: 20px; display: flex; gap: 12px; align-items: center; min-height: 44px; padding: 16px; border-radius: var(--qm-radius-lg); background: var(--blue-soft); color: var(--md-sys-color-on-secondary-container, #123c6b); font-weight: 700; }
.spin { width: 22px; height: 22px; flex: 0 0 22px; border-radius: 50%; border: 3px solid currentColor; border-right-color: transparent; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: no-preference) {
  .check-svg { animation: pay-pop 280ms ease-out; }
  .check-mark { stroke-dashoffset: 46; animation: pay-draw 280ms ease-out 80ms forwards; }
}
@keyframes pay-pop { from { transform: scale(.86); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes pay-draw { to { stroke-dashoffset: 0; } }
@media (prefers-reduced-motion: reduce) {
  .spin { animation: none; border-right-color: currentColor; opacity: .85; }
}
.note { margin: 16px 0 0; padding: 12px 14px; border-radius: var(--qm-radius-md); background: var(--bg); color: var(--ink-2); }
.err { color: var(--red); font-weight: 600; margin: 10px 0 0; }
.secure { text-align: center; margin: 10px 0 0; }
.foot { text-align: center; margin-top: 18px; }
.foot a, .note a { display: inline-flex; align-items: center; min-height: 44px; padding: 0 2px; }
/* Dark mode (issue #146): one accent on links, status is icon + word with no tint.
   Customer pages stay forced light; these rules apply when the document is dark. */
html.dark .paid-headline,
html.dark .check-mark { color: var(--ui-success, #5ee9b5); }
html.dark .check-ring { fill: none; stroke: var(--ui-success, #5ee9b5); stroke-width: 3; }
html.dark .check-mark { stroke: var(--ui-success, #5ee9b5); }
html.dark h1 { color: var(--ink); }
html.dark .items .total td { border-top-color: var(--ink); }
html.dark .paid-amount { color: var(--ink); }
html.dark .badge { background: transparent; box-shadow: none; color: var(--ui-warning, #ffd230); }
html.dark .badge.paid { background: transparent; box-shadow: none; color: var(--ui-success, #5ee9b5); }
html.dark .pay-doc a { color: var(--color-secondary, #7ba2cf); }
html.dark .confirming { background: transparent; color: var(--ink); }
html.dark .choice.on { background: var(--color-surface-container); border-color: var(--color-outline); }
html.dark .choice.on strong { color: var(--ink); }
html.dark .deposit-line { background: transparent; color: var(--ui-warning, #ffd230); box-shadow: inset 0 0 0 1px var(--color-outline); }
</style>
