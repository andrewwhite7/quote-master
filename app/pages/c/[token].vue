<script setup lang="ts">
// The customer's portal: https://<app>/c/<token>. No account. One link shows
// that customer's quotes, invoices, and warranties. Branding matches the
// quote present page (company swatch and logo).
import { money, quoteDate } from '~/utils/helpers'
import { fromDayKey, invoiceLabel, isValidDay } from '~/utils/jobs'
import { applyBrand } from '~/utils/brand'
import { callUrl } from '~/utils/phone'
import type { QuoteStatus } from '~/utils/types'

definePageMeta({ layout: false })

interface PortalQuote {
  number: number
  title: string
  status: QuoteStatus
  date: string
  total: number
  totalHigh: number | null
  viewPath: string | null
}
interface PortalInvoice {
  number: number
  date: string
  amount: number
  amount_paid: number
  balance_due: number
  status: 'paid' | 'partial' | 'unpaid'
  payPath: string | null
}
interface PortalWarranty {
  name: string
  startDate: string
  status: string
  components: Array<{ label: string, status: string }>
}
interface PortalPayload {
  customerName: string
  business: { name: string, phone: string, email: string, website: string, brand: string, logo: string }
  quotes: PortalQuote[]
  invoices: PortalInvoice[]
  warranties: PortalWarranty[]
}

const route = useRoute()
const token = String(route.params.token || '')
const data = ref<PortalPayload | null>(null)
const failed = ref('')

function safePath(path: string | null, prefix: '/s/' | '/pay/'): string {
  if (!path || !path.startsWith(prefix) || path.includes('..') || path.includes('\\') || path.includes('//')) return ''
  return path
}
function dayText(key: string) {
  if (!isValidDay(key)) return ''
  return fromDayKey(key).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}
function when(iso: string) {
  const t = new Date(iso).getTime()
  return Number.isFinite(t) ? quoteDate({ createdAt: iso }) : ''
}
function quoteTotal(q: PortalQuote) {
  if (q.totalHigh != null && q.totalHigh !== q.total) return `${money(q.total)}–${money(q.totalHigh)}`
  return money(q.total)
}
function invoiceWords(inv: PortalInvoice) {
  if (inv.status === 'paid' || inv.balance_due <= 0.005) return 'Paid'
  if (inv.status === 'partial' || inv.amount_paid > 0) return `Partly paid: ${money(inv.amount_paid)} paid, ${money(inv.balance_due)} due`
  return 'Unpaid'
}
function invoiceFigure(inv: PortalInvoice) {
  if (inv.status === 'partial' || (inv.amount_paid > 0 && inv.balance_due > 0.005)) return ''
  return money(inv.status === 'paid' || inv.balance_due <= 0.005 ? inv.amount : inv.balance_due)
}
const CUSTOMER_QUOTE_STATUS: Record<QuoteStatus, string> = {
  draft: 'Draft',
  sent: 'Awaiting your approval',
  approved: 'You approved this',
  declined: 'You declined this',
}
function quoteLabel(status: QuoteStatus) {
  return CUSTOMER_QUOTE_STATUS[status] ?? status
}
function siteHref(site?: string) {
  const s = (site ?? '').trim()
  if (!s || /^\s*javascript:/i.test(s)) return ''
  return /^https?:\/\//i.test(s) ? s : `https://${s}`
}

onMounted(async () => {
  try {
    const r = await $fetch<PortalPayload>(`/api/public/c/${encodeURIComponent(token)}`)
    data.value = r
    applyBrand(r.business.brand)
    useHead({
      title: r.business.name ? `${r.business.name} · Your paperwork` : 'Your paperwork',
      meta: [{ name: 'robots', content: 'noindex' }],
    })
  } catch (e) {
    const status = (e as { statusCode?: number, status?: number }).statusCode ?? (e as { status?: number }).status
    failed.value = status === 429
      ? 'This page is busy. Wait a minute and try again.'
      : status === 404
        ? 'This link is not available. Ask the company to send a new one.'
        : 'This page didn’t load. Check your connection and try again.'
  }
})

const tel = computed(() => data.value ? callUrl(data.value.business.phone) : '')
</script>

<template>
  <div class="portal">
    <template v-if="data">
      <header class="hero">
        <div class="wrap brand-row">
          <span v-if="data.business.logo" class="brand-mark"><img :src="data.business.logo" :alt="`${data.business.name} logo`"></span>
          <div class="brand-copy">
            <div class="biz">{{ data.business.name }}</div>
            <div v-if="data.business.phone || data.business.website" class="hero-sub">
              <a v-if="tel" :href="tel">{{ data.business.phone }}</a><template v-if="tel && siteHref(data.business.website)"> · </template><a v-if="siteHref(data.business.website)" :href="siteHref(data.business.website)" target="_blank" rel="noopener noreferrer">{{ data.business.website }}</a>
            </div>
          </div>
        </div>
      </header>
      <main class="wrap">
        <section class="card sheet">
          <h1>{{ data.customerName ? `Hi ${data.customerName}` : 'Your paperwork' }}</h1>
          <p class="lead">Quotes, invoices, and warranties from {{ data.business.name || 'this company' }}.</p>
        </section>

        <section class="block" aria-labelledby="portal-quotes">
          <h2 id="portal-quotes">Quotes</h2>
          <div v-if="data.quotes.length" class="card stack">
            <article v-for="q in data.quotes" :key="`${q.number}-${q.date}`" class="paper">
              <div class="paper-main">
                <h3>Quote #{{ q.number }}<template v-if="q.title"> · {{ q.title }}</template></h3>
                <p class="meta">{{ quoteLabel(q.status) }}<template v-if="when(q.date)"> · {{ when(q.date) }}</template></p>
                <p class="amt">{{ quoteTotal(q) }}</p>
              </div>
              <NuxtLink v-if="safePath(q.viewPath, '/s/')" class="btn primary open" :to="safePath(q.viewPath, '/s/')">View quote</NuxtLink>
            </article>
          </div>
          <p v-else class="empty">No quotes yet.</p>
        </section>

        <section class="block" aria-labelledby="portal-invoices">
          <h2 id="portal-invoices">Invoices</h2>
          <div v-if="data.invoices.length" class="card stack">
            <article v-for="inv in data.invoices" :key="`${inv.number}-${inv.date}`" class="paper">
              <div class="paper-main">
                <h3>{{ invoiceLabel(inv.number) }}</h3>
                <p class="meta">{{ invoiceWords(inv) }}<template v-if="when(inv.date)"> · {{ when(inv.date) }}</template></p>
                <p v-if="invoiceFigure(inv)" class="amt">{{ invoiceFigure(inv) }}</p>
              </div>
              <NuxtLink v-if="safePath(inv.payPath, '/pay/')" class="btn primary open" :to="safePath(inv.payPath, '/pay/')">{{ inv.balance_due > 0.005 ? 'Pay invoice' : 'View invoice' }}</NuxtLink>
            </article>
          </div>
          <p v-else class="empty">No invoices yet.</p>
        </section>

        <section class="block" aria-labelledby="portal-warranties">
          <h2 id="portal-warranties">Warranties</h2>
          <div v-if="data.warranties.length" class="card stack">
            <article v-for="(w, i) in data.warranties" :key="`${w.name}-${w.startDate}-${i}`" class="paper">
              <div class="paper-main">
                <h3>{{ w.name }}</h3>
                <p class="meta">{{ w.status }}<template v-if="dayText(w.startDate)"> · Started {{ dayText(w.startDate) }}</template></p>
                <ul v-if="w.components.length" class="parts">
                  <li v-for="(part, p) in w.components" :key="`${part.label}-${p}`">{{ part.label }} · {{ part.status }}</li>
                </ul>
              </div>
            </article>
          </div>
          <p v-else class="empty">No warranties on file.</p>
        </section>

        <p class="foot">Questions? <a v-if="tel" :href="tel">Call {{ data.business.phone }}</a><template v-if="tel && data.business.email"> or </template><a v-if="data.business.email" :href="`mailto:${data.business.email}`">email {{ data.business.email }}</a><template v-if="!tel && !data.business.email">Contact the company that sent this link.</template></p>
      </main>
    </template>
    <div v-else-if="failed" class="miss" role="status">
      <h1>Link not available</h1>
      <p>{{ failed }}</p>
    </div>
    <div v-else class="miss"><p>Loading your paperwork…</p></div>
  </div>
</template>

<style scoped>
.portal { min-height: 100vh; background: var(--bg); overflow-x: clip; padding-bottom: calc(var(--safe-bottom) + 32px); }
.wrap { max-width: 640px; margin: 0 auto; padding: 0 16px; min-width: 0; }
.hero { background: var(--brand-band, var(--navy)); color: #fff; padding: calc(var(--safe-top) + 28px) 0 56px; }
.brand-row { display: flex; align-items: center; gap: 14px; min-width: 0; }
.brand-copy { min-width: 0; }
.brand-mark { flex: 0 0 auto; height: 56px; min-width: 56px; max-width: 140px; padding: 6px; border-radius: var(--qm-radius-md); background: #fff; display: grid; place-items: center; }
.brand-mark img { max-height: 44px; max-width: 128px; object-fit: contain; display: block; }
.biz { font-size: var(--qm-text-2xl); font-weight: 800; overflow-wrap: anywhere; }
.hero-sub, .hero-sub a { margin-top: 4px; color: #fff; font-size: var(--text-md); overflow-wrap: anywhere; }
.hero-sub a { text-decoration: underline; text-underline-offset: 2px; }
.sheet { padding: 22px 18px 8px; margin-top: -36px; position: relative; }
.sheet h1 { margin: 0; font-size: var(--qm-text-3xl); font-weight: 800; letter-spacing: -.02em; overflow-wrap: anywhere; }
.lead { margin: 8px 0 12px; color: var(--ink-2); overflow-wrap: anywhere; }
.block { min-width: 0; margin-top: 22px; }
.block h2 { margin: 0 0 8px; font-size: var(--qm-text-xl); }
.stack { min-width: 0; }
.paper { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; min-width: 0; padding: 14px 16px; border-top: 1px solid var(--line-2); }
.paper:first-child { border-top: 0; }
.paper-main { flex: 1 1 12rem; min-width: 0; }
.paper h3 { margin: 0; font-size: 17px; font-weight: 700; overflow-wrap: anywhere; }
.meta { margin: 4px 0 0; color: var(--ink-3); font-size: var(--qm-text-sm); overflow-wrap: anywhere; }
.amt { margin: 4px 0 0; font-weight: 800; font-variant-numeric: tabular-nums; }
.open { flex: 1 1 9rem; text-decoration: none; white-space: normal; text-align: center; }
.parts { margin: 8px 0 0; padding: 0; list-style: none; }
.parts li { margin: 0; padding: 2px 0; color: var(--ink-2); overflow-wrap: anywhere; }
.empty { margin: 0; color: var(--ink-3); }
.foot { margin: 28px 0 0; color: var(--ink-3); overflow-wrap: anywhere; }
.foot a { color: var(--brand-link, var(--blue)); }
.miss { max-width: 640px; margin: 0 auto; padding: calc(var(--safe-top) + 72px) 20px 40px; min-width: 0; }
.miss h1 { margin: 0 0 8px; font-size: var(--qm-text-2xl); overflow-wrap: anywhere; }
.miss p { margin: 0; color: var(--ink-2); overflow-wrap: anywhere; }
</style>
