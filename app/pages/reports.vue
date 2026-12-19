<script setup lang="ts">
import { money } from '~/utils/helpers'
import {
  formatPercent,
  monthLabel,
  reportMonthChoices,
  techReportsRedirect,
  type ReportSummary,
  type TierBucket,
} from '~/utils/reportMetrics'

const { can, session } = useSession()
const api = useApi()
const router = useRouter()

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const months = reportMonthChoices(new Date(), timeZone)
const month = ref(months[0] ?? '')
const summary = ref<ReportSummary | null>(null)
const loading = ref(false)
const loadError = ref('')

watch(() => session.member?.role, (role) => {
  if (techReportsRedirect('/reports', role)) void router.replace('/')
}, { immediate: true })

let request = 0
async function load() {
  const member = session.member
  if (!member || !can.revenue || !month.value) return
  const id = ++request
  loading.value = true
  loadError.value = ''
  summary.value = null
  try {
    const params = new URLSearchParams({ month: month.value, tz: timeZone, orgId: member.orgId })
    const result = await api<ReportSummary>(`/api/reports/summary?${params}`, 'GET')
    if (id !== request) return
    summary.value = result
  } catch (e) {
    if (id !== request) return
    loadError.value = e instanceof Error && e.message ? e.message : 'Could not load reports'
  } finally {
    if (id === request) loading.value = false
  }
}

watch(month, () => { void load() })
watch(() => session.member?.orgId, () => { void load() }, { immediate: true })

const tiers: Array<{ key: TierBucket, label: string, target: number }> = [
  { key: 'good', label: 'Good', target: 0.15 },
  { key: 'better', label: 'Better', target: 0.74 },
  { key: 'best', label: 'Best', target: 0.11 },
]

function dollars(n: number | null): string {
  return n == null ? '—' : money(n)
}

function fillWidth(share: number | null): string {
  if (share == null || !Number.isFinite(share) || share <= 0) return '0%'
  return `${Math.min(100, share * 100)}%`
}

function versus(share: number | null, target: number): string {
  if (share == null) return 'No approved quotes'
  const pts = Math.round((share - target) * 1000) / 10
  if (pts === 0) return 'On target'
  const amount = Number.isInteger(Math.abs(pts)) ? String(Math.abs(pts)) : Math.abs(pts).toFixed(1)
  return pts > 0 ? `${amount} points over target` : `${amount} points under target`
}
</script>

<template>
  <div v-if="can.revenue" class="page reports" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="large-title">Reports</h1>
    <label class="field">
      <span>Month</span>
      <select v-model="month" class="input" aria-label="Month">
        <option v-for="m in months" :key="m" :value="m">{{ monthLabel(m) }}</option>
      </select>
    </label>

    <p v-if="loading" class="muted status-line">Loading this month…</p>
    <p v-else-if="loadError" class="err" role="alert">{{ loadError }}</p>
    <template v-else-if="summary">
      <EmptyState v-if="summary.empty" icon="i-lucide-chart-column" title="No quotes this month" data-testid="reports-empty">
        Drafts aren’t included. When a quote is sent to a customer, it shows up here.
      </EmptyState>
      <template v-else>
        <section class="block" aria-labelledby="close-h">
          <h2 id="close-h">Close rate</h2>
          <p class="hero-rate tabular" data-testid="close-rate">{{ formatPercent(summary.closeRate) }}</p>
          <p class="muted lead">Approved quotes divided by quotes sent this month.</p>
          <div class="counts">
            <div class="stat"><b class="tabular">{{ summary.sent }}</b><span>Sent</span></div>
            <div class="stat"><b class="tabular">{{ summary.approved }}</b><span>Approved</span></div>
            <div class="stat"><b class="tabular">{{ summary.declined }}</b><span>Declined</span></div>
            <div class="stat"><b class="tabular">{{ summary.expired }}</b><span>Expired</span></div>
          </div>
          <p v-if="summary.open" class="muted">{{ summary.open }} still open.</p>
        </section>

        <section class="block" aria-labelledby="ticket-h">
          <h2 id="ticket-h">Sold this month</h2>
          <div class="money-row">
            <div class="stat">
              <b class="tabular" data-testid="average-ticket">{{ dollars(summary.averageTicket) }}</b>
              <span>Average ticket</span>
            </div>
            <div class="stat">
              <b class="tabular" data-testid="total-sold">{{ dollars(summary.totalSold) }}</b>
              <span>Total sold · {{ summary.soldCount }} approved</span>
            </div>
          </div>
        </section>

        <section class="block" aria-labelledby="mix-h">
          <h2 id="mix-h">Option mix</h2>
          <p class="muted lead">Share of approved quotes. The mark on each bar is the target.</p>
          <div v-for="tier in tiers" :key="tier.key" class="mix">
            <div class="mix-top">
              <span>{{ tier.label }}</span>
              <span class="tabular">{{ formatPercent(summary.optionMix[tier.key].share) }}</span>
            </div>
            <div class="track" :aria-label="`${tier.label} ${formatPercent(summary.optionMix[tier.key].share)}, target ${formatPercent(tier.target)}`">
              <span class="fill" :style="{ width: fillWidth(summary.optionMix[tier.key].share) }"></span>
              <span class="mark" :style="{ left: fillWidth(tier.target) }"></span>
            </div>
            <p class="muted mix-note">Target {{ formatPercent(tier.target) }} · {{ versus(summary.optionMix[tier.key].share, tier.target) }}</p>
          </div>
          <p v-if="summary.optionMix.other.count" class="muted">
            Other tiers: {{ summary.optionMix.other.count }} ({{ formatPercent(summary.optionMix.other.share) }}).
          </p>
        </section>
      </template>

      <details class="how">
        <summary>How these are calculated</summary>
        <div class="how-body">
          <p><strong>Close rate.</strong> Quotes sent to the customer this month, and how many of those are approved. Sent means a customer link or email went out. The date is the first send, so a later resend stays in the original month. Drafts are left out. Declined and expired are the rest of that sent group. A quote sent this month and approved later still counts as approved here. Marking a quote sent without a link or email does not place it in a month.</p>
          <p><strong>Average ticket and total sold.</strong> Quotes whose approval date is in the month, including one marked approved in person. The amount is the total saved on the approval (the option they chose, plus any add-ons). That is the sold amount this app shows on the quote. Invoice totals and payments are not used, so a deposit or a later invoice does not change the ticket.</p>
          <p><strong>Option mix.</strong> Of those approved quotes, the share whose chosen option is Good, Better, or Best. Targets are 15% Good, 74% Better, and 11% Best. Any other tier is Other.</p>
          <p><strong>Month.</strong> The calendar month in this device’s time zone. A quote with no send date and no approval date in the month is not included.</p>
        </div>
      </details>
    </template>
  </div>
</template>

<style scoped>
.reports { min-width: 0; max-width: 100%; }
.reports :where(p, h1, h2, span, b) { overflow-wrap: anywhere; }
.status-line { margin: 16px 0; }
.err { color: var(--red); font-weight: 600; margin: 16px 0; }
.block { min-width: 0; margin-top: 22px; }
.block h2 { margin: 0 0 6px; font-size: var(--qm-text-xl); }
.hero-rate { margin: 0; font-size: 40px; line-height: 1.1; font-weight: 800; letter-spacing: -0.03em; }
.lead { margin: 6px 0 0; }
.counts, .money-row { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-top: 12px; }
.stat {
  min-width: 0; padding: 12px; border: 1px solid var(--line); border-radius: var(--qm-radius-lg);
  background: var(--color-surface);
}
.stat b { display: block; font-size: 22px; line-height: 1.2; font-weight: 800; }
.stat span { display: block; margin-top: 2px; color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 600; }
.mix { min-width: 0; margin-top: 14px; }
.mix-top { display: flex; justify-content: space-between; gap: 12px; font-weight: 700; }
.track { position: relative; height: 10px; margin-top: 6px; border-radius: 99px; background: var(--navy-soft); }
.fill { display: block; height: 100%; border-radius: 99px; background: var(--ui-primary); max-width: 100%; }
.mark { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; background: var(--ink); }
.mix-note { margin: 4px 0 0; }
.how { margin-top: 22px; min-width: 0; }
.how summary {
  min-height: 44px; display: flex; align-items: center; font-weight: 700; cursor: pointer;
}
.how-body { display: grid; gap: 10px; padding-bottom: 8px; }
.how-body p { margin: 0; color: var(--ink-2); }
@media (max-width: 560px) {
  .money-row { grid-template-columns: minmax(0, 1fr); }
}
</style>
