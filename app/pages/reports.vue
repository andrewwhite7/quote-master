<script setup lang="ts">
import { money } from '~/utils/helpers'
import {
  formatPercent,
  monthLabel,
  reportMonthChoices,
  techReportsRedirect,
  type ReportSummary,
  type TierBucket,
  versusTarget,
} from '~/utils/reportMetrics'
import type { TechScoreRow } from '~/utils/techScoreboard'

type ReportsPayload = ReportSummary & { techs?: TechScoreRow[] }

const { can, session } = useSession()
const api = useApi()
const router = useRouter()

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const months = reportMonthChoices(new Date(), timeZone)
const month = ref(months[0] ?? '')
const summary = ref<ReportsPayload | null>(null)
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
    const result = await api<ReportsPayload>(`/api/reports/summary?${params}`, 'GET')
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
  return versusTarget(share, target)
}

const techs = computed(() => summary.value?.techs ?? [])
const showQuoteEmpty = computed(() => !!summary.value?.empty && techs.value.length === 0)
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
      <EmptyState v-if="showQuoteEmpty" icon="i-lucide-chart-column" title="No quotes this month" data-testid="reports-empty">
        Drafts aren’t included. When a quote is sent to a customer, it shows up here.
      </EmptyState>
      <template v-else>
        <template v-if="!summary.empty">
          <section class="block" aria-labelledby="close-h">
            <h2 id="close-h">Close rate</h2>
            <p class="hero-rate tabular" data-testid="close-rate">{{ formatPercent(summary.closeRate) }}</p>
            <p class="muted lead">Of quotes first sent this month: how many of those are approved now. This is not the same count as quotes approved this month.</p>
            <div class="counts">
              <div class="stat"><b class="tabular">{{ summary.sent }}</b><span>Sent this month</span></div>
              <div class="stat"><b class="tabular" data-testid="close-approved">{{ summary.approved }}</b><span>Approved of those sent</span></div>
              <div class="stat"><b class="tabular">{{ summary.declined }}</b><span>Declined of those sent</span></div>
              <div class="stat"><b class="tabular">{{ summary.expired }}</b><span>Expired of those sent</span></div>
            </div>
            <p v-if="summary.open" class="muted">{{ summary.open }} of those sent still open.</p>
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
                <span>Total sold · {{ summary.soldCount }} approved this month</span>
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

        <section v-if="techs.length" class="block" aria-labelledby="score-h" data-testid="tech-scoreboard">
          <h2 id="score-h">Tech scoreboard</h2>
          <p class="muted lead">Close rate and ticket sit next to time on job, so a faster finish is not the only measure.</p>
          <div class="score-cards">
            <article v-for="row in techs" :key="row.techId || 'unassigned'" class="score-card">
              <h3>{{ row.name }}</h3>
              <dl>
                <div><dt>Close rate</dt><dd class="tabular">{{ formatPercent(row.closeRate) }}</dd></div>
                <div><dt>Revenue</dt><dd class="tabular">{{ dollars(row.revenue) }}</dd></div>
                <div><dt>Avg ticket</dt><dd class="tabular">{{ dollars(row.averageTicket) }}</dd></div>
                <div><dt>Jobs done</dt><dd class="tabular">{{ row.jobsDone }}</dd></div>
                <div><dt>Avg time on job</dt><dd class="tabular">{{ row.avgTimeLabel }}</dd></div>
              </dl>
            </article>
          </div>
          <div class="score-table-wrap">
            <table class="score-table">
              <thead>
                <tr>
                  <th scope="col">Tech</th>
                  <th scope="col">Close rate</th>
                  <th scope="col">Revenue</th>
                  <th scope="col">Avg ticket</th>
                  <th scope="col">Jobs done</th>
                  <th scope="col">Avg time on job</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in techs" :key="row.techId || 'unassigned'">
                  <th scope="row">{{ row.name }}</th>
                  <td class="tabular">{{ formatPercent(row.closeRate) }}</td>
                  <td class="tabular">{{ dollars(row.revenue) }}</td>
                  <td class="tabular">{{ dollars(row.averageTicket) }}</td>
                  <td class="tabular">{{ row.jobsDone }}</td>
                  <td class="tabular">{{ row.avgTimeLabel }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </template>

      <details class="how">
        <summary>How these are calculated</summary>
        <div class="how-body">
          <p><strong>Close rate.</strong> Quotes sent to the customer this month, and how many of those are approved. Sent means a customer link or email went out. The date is the first send, so a later resend stays in the original month. Drafts are left out. Declined and expired are the rest of that sent group. A quote sent this month and approved later still counts as approved here. Marking a quote sent without a link or email does not place it in a month.</p>
          <p><strong>Average ticket and total sold.</strong> Quotes whose approval date is in the month, including one marked approved in person. The amount is the total saved on the approval (the option they chose, plus any add-ons). That is the sold amount this app shows on the quote. Invoice totals and payments are not used, so a deposit or a later invoice does not change the ticket.</p>
          <p><strong>Option mix.</strong> Of those approved quotes, the share whose chosen option is Good, Better, or Best. Targets are 15% Good, 74% Better, and 11% Best. Any other tier is Other.</p>
          <p><strong>Month.</strong> The calendar month in this device’s time zone. A quote with no send date and no approval date in the month is not included.</p>
          <p><strong>Tech scoreboard.</strong> The same close rate, revenue, and average ticket, split by technician. A quote follows the job’s assignee when a job exists; otherwise the person who created the quote. Quotes and jobs with nobody attached sit in Unassigned. Jobs done are finished jobs whose completion date is in the month. Average time on job is completion minus the first Start, and only counts when both times exist and the finish is not before the start. Older jobs without a start time show as —.</p>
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
.score-cards { display: grid; gap: 8px; margin-top: 12px; }
.score-card {
  min-width: 0; padding: 12px; border: 1px solid var(--line); border-radius: var(--qm-radius-lg);
  background: var(--color-surface);
}
.score-card h3 { margin: 0 0 8px; font-size: var(--qm-text-lg); }
.score-card dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 0; }
.score-card dt { color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 600; }
.score-card dd { margin: 2px 0 0; font-size: 18px; font-weight: 800; }
.score-table-wrap { display: none; min-width: 0; margin-top: 12px; }
.score-table { width: 100%; border-collapse: collapse; }
.score-table th, .score-table td {
  padding: 10px 8px; text-align: left; border-bottom: 1px solid var(--line); vertical-align: top;
}
.score-table thead th { color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 700; }
.score-table tbody th { font-weight: 700; }
.how { margin-top: 22px; min-width: 0; }
.how summary {
  min-height: 44px; display: flex; align-items: center; font-weight: 700; cursor: pointer;
}
.how-body { display: grid; gap: 10px; padding-bottom: 8px; }
.how-body p { margin: 0; color: var(--ink-2); }
@media (max-width: 560px) {
  .money-row { grid-template-columns: minmax(0, 1fr); }
}
@media (min-width: 800px) {
  .score-cards { display: none; }
  .score-table-wrap { display: block; }
}
</style>
