<script setup lang="ts">
// The job screen. Made for a driveway: the next step is one big button.
import type { JobStatus } from '~/utils/types'
import { dayLabel, invoiceLabel, isSunday, JOB_FLOW, JOB_STATUS_LABEL, jobTotal } from '~/utils/jobs'
import { balanceOf } from '~/utils/payments'
import { money } from '~/utils/helpers'
import { digits } from '~/utils/customers'
import { currentCoverageForEquipment, warrantyIdForJob } from '~/utils/warranty'

definePageMeta({ layout: false })
const route = useRoute()
const router = useRouter()
const { state, invoiceJob, deleteJob, ensureWarrantiesForJob } = useStore()
const { can } = useSession()
const { sendConfirmation } = useJobs()
const toast = useAppToast()

const job = computed(() => state.jobs.find((j) => j.id === route.params.id))
const invoice = computed(() => job.value?.invoiceId ? state.invoices.find((i) => i.id === job.value!.invoiceId) : undefined)
const equipment = computed(() => job.value?.equipmentId ? state.equipment.find((e) => e.id === job.value!.equipmentId) : undefined)
const quote = computed(() => job.value?.quoteId ? state.quotes.find((q) => q.id === job.value!.quoteId) : undefined)
const total = computed(() => job.value ? jobTotal(job.value) : 0)
const tel = computed(() => job.value && digits(job.value.customer.phone))
/** This job's own warranty record, once the work is completed. */
const warrantyRecord = computed(() => job.value ? state.warranties.find((r) => r.id === warrantyIdForJob(job.value!.id)) : undefined)
/** Coverage from earlier jobs on this same door — what a tech in the driveway needs before charging for a part. */
const existingCoverage = computed(() => {
  const j = job.value
  if (!j?.equipmentId || (j.status !== 'scheduled' && j.status !== 'in_progress')) return []
  return currentCoverageForEquipment(state.warranties.filter((r) => r.jobId !== j.id), j.equipmentId)
})
const mapUrl = computed(() => job.value?.serviceAddress ? `https://maps.apple.com/?q=${encodeURIComponent(job.value.serviceAddress)}` : '')

function setStatus(s: JobStatus) {
  if (!job.value) return
  job.value.status = s
  job.value.updatedAt = new Date().toISOString()
  if (s === 'completed') ensureWarrantiesForJob(job.value)
}
function completeAndInvoice() {
  const inv = invoiceJob(job.value!)
  router.push(`/invoices/${inv.id}`)
}

/** The one big button: whatever comes next for this job. */
const next = computed<{ label: string, run: () => void, tone: string } | null>(() => {
  const j = job.value
  if (!j) return null
  switch (j.status) {
    case 'scheduled': return { label: '▶  Start job', tone: 'blue', run: () => setStatus('in_progress') }
    case 'in_progress': return can.revenue
      ? { label: '✓  Complete & invoice', tone: 'green', run: completeAndInvoice }
      : { label: '✓  Mark completed', tone: 'green', run: () => setStatus('completed') }
    case 'completed': return can.revenue ? { label: 'Create invoice', tone: 'green', run: completeAndInvoice } : null
    case 'invoiced': return can.revenue ? { label: `Record payment · ${money(invoice.value ? balanceOf(invoice.value) : total.value)} due`, tone: 'green', run: () => router.push(`/invoices/${j.invoiceId}?pay=1`) } : null
    case 'cancelled': return { label: 'Reopen job', tone: 'blue', run: () => setStatus('scheduled') }
    default: return null
  }
})
const stepIndex = computed(() => job.value ? JOB_FLOW.indexOf(job.value.status) : -1)

// ---- change status by hand (before there's an invoice)
const changing = ref(false)
const manual: JobStatus[] = ['scheduled', 'in_progress', 'completed', 'cancelled']
function pick(s: JobStatus) {
  changing.value = false
  setStatus(s)
}

// ---- more
const more = ref(false)
const sending = ref(false)
const canConfirm = computed(() => !!job.value?.scheduledDate && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(job.value.customer.email.trim()) && job.value.status !== 'cancelled')
// Paid: ask first, in the app (browser pop-ups can be blocked, and then the
// tap silently did nothing).
const confirmingDelete = ref(false)
const deleteTitle = computed(() => invoice.value?.status === 'paid' ? 'Delete a paid job?' : invoice.value ? 'Delete this job and invoice?' : 'Delete this job?')
function remove() {
  more.value = false
  confirmingDelete.value = true
}
function doRemove() {
  confirmingDelete.value = false
  const j = job.value!
  const undo = deleteJob(j.id)
  router.replace('/jobs')
  toast.show(`Job deleted${invoice.value ? ' with its invoice' : ''}`, { label: 'Undo', run: undo })
}
async function confirmAgain() {
  more.value = false
  sending.value = true
  try { toast.show(`Confirmation emailed to ${await sendConfirmation(job.value!.id)}`) } catch (e) { toast.show((e as Error).message) } finally { sending.value = false }
}
</script>

<template>
  <div v-if="job">
    <header class="topbar">
      <div class="side"><NuxtLink to="/jobs" class="btn ghost sm" style="padding-left:4px">‹ Jobs</NuxtLink></div>
      <h1>{{ job.customer.name || 'Job' }}</h1>
      <div class="side end">
        <NuxtLink :to="`/jobs/${job.id}/edit`" class="btn ghost sm">Edit</NuxtLink>
        <button class="btn ghost sm" @click="more = true">More</button>
      </div>
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px)">
      <!-- Status: where the job is, and the next step -->
      <div class="card status-card">
        <div class="row">
          <span class="chip big-chip" :class="job.status" data-testid="job-status">{{ JOB_STATUS_LABEL[job.status] }}</span>
          <span class="spacer" />
          <button v-if="!job.invoiceId && job.status !== 'paid'" class="btn ghost sm" @click="changing = true">Change status</button>
        </div>
        <ol class="steps" aria-label="Job progress">
          <li v-for="(s, i) in JOB_FLOW" :key="s" :class="{ done: stepIndex >= 0 && i < stepIndex, now: i === stepIndex, paid: s === 'paid' }">{{ JOB_STATUS_LABEL[s] }}</li>
        </ol>
        <button v-if="next" class="btn block next" :class="next.tone" @click="next.run">{{ next.label }}</button>
        <div v-else-if="job.status === 'paid'" class="paid-banner">✓ Paid<template v-if="invoice?.payment"> · {{ money(invoice.payment.amount) }}</template></div>
        <button v-if="can.revenue && job.status === 'scheduled'" class="btn ghost block" style="margin-top:6px" @click="completeAndInvoice">Complete & invoice now</button>
        <button v-if="can.revenue && job.status === 'in_progress'" class="btn ghost block" style="margin-top:6px" @click="setStatus('completed')">Mark completed (invoice later)</button>
      </div>

      <!-- When and where -->
      <div class="card info">
        <div class="when">
          <div class="when-day" :class="{ none: !job.scheduledDate }">{{ dayLabel(job.scheduledDate) }}</div>
          <div v-if="job.arrivalWindow" class="when-win tabular">{{ job.arrivalWindow }}</div>
        </div>
        <p v-if="isSunday(job.scheduledDate)" class="warn-box" style="margin:10px 0 0">⚠️ This is a Sunday. True Safe is closed on Sundays.</p>
        <div v-if="job.serviceAddress" class="addr">{{ job.serviceAddress }}</div>
        <NuxtLink v-if="equipment" :to="`/equipment/${equipment.id}`" class="assignee" style="display:block">
          Equipment: <strong>{{ equipment.kind === 'door' ? 'Door' : 'Opener' }} · {{ [equipment.brand, equipment.model].filter(Boolean).join(' ') || 'Unnamed' }}</strong>
        </NuxtLink>
        <div class="assignee">Assigned to <strong>{{ job.assigneeName || 'Unassigned' }}</strong></div>
        <div class="actions">
          <a v-if="tel" :href="`tel:${tel}`" class="act"><span>📞</span>Call</a>
          <a v-if="tel" :href="`sms:${tel}`" class="act"><span>💬</span>Text</a>
          <a v-if="mapUrl" :href="mapUrl" target="_blank" rel="noopener" class="act"><span>📍</span>Directions</a>
          <NuxtLink v-if="job.customerId" :to="`/customers/${job.customerId}`" class="act"><span>👤</span>Customer</NuxtLink>
        </div>
      </div>

      <template v-if="warrantyRecord || existingCoverage.length">
        <div class="section-title">Warranty</div>
        <div class="list">
          <NuxtLink v-if="warrantyRecord" :to="`/warranties/${warrantyRecord.id}`" class="list-row">
            <span class="grow"><strong>Coverage from this job</strong><div style="margin-top:6px"><WarrantyChips :record="warrantyRecord" /></div></span>
            <span class="chev">›</span>
          </NuxtLink>
          <NuxtLink v-for="cov in existingCoverage" :key="cov.component.key + cov.record.id" :to="`/warranties/${cov.record.id}`" class="list-row">
            <span class="grow"><strong>Existing coverage on this door</strong><div class="sub">From an earlier job — don't charge for a covered part</div><div style="margin-top:6px"><WarrantyChips :record="cov.record" /></div></span>
            <span class="chev">›</span>
          </NuxtLink>
        </div>
      </template>

      <div class="section-title">Work</div>
      <div class="list">
        <div v-if="job.description" class="list-row" style="white-space:pre-line">{{ job.description }}</div>
        <div v-for="it in job.items" :key="it.id" class="list-row">
          <span class="grow">{{ it.name }}<span v-if="it.qty !== 1" class="muted"> × {{ it.qty }}</span></span>
          <span v-if="can.revenue" class="tabular">{{ money(it.qty * it.price) }}</span>
        </div>
        <div v-if="can.revenue" class="list-row total-row"><strong class="grow">Total</strong><strong class="tabular" data-testid="job-total">{{ money(total) }}</strong></div>
      </div>

      <div class="section-title">Photos</div>
      <PhotoGrid :job-id="job.id" :job="job" addable />

      <div class="section-title">Linked</div>
      <div class="list">
        <NuxtLink v-if="equipment && job.customerId" :to="`/equipment/${equipment.id}`" class="list-row"><span class="grow"><strong>{{ equipment.kind === 'door' ? 'Door' : 'Opener' }}</strong><div class="sub">{{ [equipment.brand, equipment.model, equipment.size].filter(Boolean).join(' · ') }}</div></span><span class="chev">›</span></NuxtLink>
        <NuxtLink v-if="quote" :to="`/q/${quote.id}`" class="list-row"><span class="grow"><strong>Quote #{{ quote.number }}</strong><div class="sub">{{ quote.title }}</div></span><span class="chev">›</span></NuxtLink>
        <NuxtLink v-if="invoice && can.revenue" :to="`/invoices/${invoice.id}`" class="list-row">
          <span class="grow"><strong>Invoice {{ invoiceLabel(invoice.number) }}</strong><div class="sub">{{ money(invoice.total) }}</div></span>
          <span class="chip" :class="invoice.status">{{ invoice.status === 'paid' ? 'Paid' : invoice.status === 'partial' ? 'Part paid' : 'Unpaid' }}</span>
        </NuxtLink>
        <div v-if="job.confirmation && can.revenue" class="list-row"><span class="grow"><strong>Confirmation emailed</strong><div class="sub">{{ job.confirmation.to }} · {{ new Date(job.confirmation.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }}</div></span></div>
        <div v-if="!quote && !invoice && !job.confirmation" class="list-row muted">Nothing linked yet</div>
      </div>
    </div>

    <div v-if="changing" class="sheet-backdrop" @click.self="changing = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Job status</h2><button class="btn ghost sm" @click="changing = false">Done</button></div>
        <div class="list">
          <button v-for="s in manual" :key="s" class="list-row" @click="pick(s)">
            <span class="grow"><strong>{{ JOB_STATUS_LABEL[s] }}</strong></span><span v-if="job.status === s">✓</span>
          </button>
        </div>
        <p class="muted" style="margin:10px 4px 0;font-size:14px">Invoiced and Paid are set by the invoice.</p>
      </div>
    </div>
    <div v-if="confirmingDelete" class="sheet-backdrop" @click.self="confirmingDelete = false">
      <div class="sheet" role="alertdialog" aria-labelledby="del-h">
        <div class="grab" />
        <h2 id="del-h" style="font-size:21px;margin:4px 0 8px">{{ deleteTitle }}</h2>
        <p style="margin:0 0 16px;color:var(--ink-2)">
          <template v-if="invoice?.status === 'paid'">Its invoice {{ invoiceLabel(invoice.number) }} was paid {{ money(invoice.payment?.amount ?? invoice.total) }}{{ invoice.payment?.method === 'card' ? ' by card through Stripe' : '' }}. Deleting removes it from Paid this month.{{ invoice.payment?.method === 'card' ? ' It doesn’t refund the customer; do that in Stripe.' : '' }}</template>
          <template v-else-if="invoice">The job and invoice {{ invoiceLabel(invoice.number) }} will be removed from active records. You can undo immediately afterward.</template>
          <template v-else>This job will be removed from active records. You can undo immediately afterward.</template>
        </p>
        <button class="btn danger block" style="min-height:54px" @click="doRemove">Delete job{{ invoice ? ' and invoice' : '' }}</button>
        <button class="btn block" style="margin-top:8px;min-height:54px" @click="confirmingDelete = false">Keep it</button>
      </div>
    </div>
    <div v-if="more" class="sheet-backdrop" @click.self="more = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Job</h2><button class="btn ghost sm" @click="more = false">Done</button></div>
        <div class="list">
          <button class="list-row" :disabled="!canConfirm || sending" @click="confirmAgain">
            <span class="grow"><strong>{{ job.confirmation ? 'Send confirmation again' : 'Send confirmation email' }}</strong><div class="sub">{{ canConfirm ? job.customer.email : 'Needs a date and the customer’s email' }}</div></span>
          </button>
          <button v-if="!job.invoiceId && job.status !== 'cancelled'" class="list-row" @click="more = false; setStatus('cancelled')"><span class="grow"><strong style="color:var(--red)">Cancel job</strong><div class="sub">Keeps it in the list as Cancelled</div></span></button>
          <button v-if="can.manage" class="list-row" @click="remove"><span class="grow"><strong style="color:var(--red)">Delete job</strong><div class="sub">For mistakes and test jobs{{ job.invoiceId ? '. Its invoice is deleted too' : '' }}. Owners and admins only.</div></span></button>
        </div>
      </div>
    </div>
  </div>
  <div v-else class="page empty"><h2>Job not found</h2><NuxtLink to="/jobs" class="btn" style="margin-top:12px">Back to jobs</NuxtLink></div>
</template>

<style scoped>
.status-card { padding: 16px; margin-top: 4px; }
.chip { text-transform: none; }
.big-chip { height: 32px; font-size: var(--text-body); padding: 0 14px; }
.steps { display: flex; gap: 4px; list-style: none; padding: 0; margin: 14px 0; }
.steps li { flex: 1; text-align: center; font-size: var(--qm-text-xs); font-weight: 700; color: var(--ink-3); padding-top: 10px; border-top: 4px solid var(--line); }
.steps li.done { color: var(--green); border-color: var(--green); }
.steps li.now { color: var(--color-primary); border-color: var(--color-primary); }
.steps li.now.paid { color: var(--color-success); border-color: var(--color-success); }
.next { min-height: 68px; font-size: var(--qm-text-xl); font-weight: 800; border-radius: var(--qm-radius-lg); }
.paid-banner { min-height: 68px; display: grid; place-items: center; border-radius: var(--qm-radius-lg); background: var(--green-soft); color: var(--green); font-size: var(--qm-text-xl); font-weight: 800; }
.info { padding: 16px; margin-top: 12px; }
.when { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; }
.when-day { font-size: var(--qm-text-2xl); font-weight: 800; color: var(--color-primary); }
.when-day.none { color: var(--ink-3); font-size: var(--qm-text-lg); }
.when-win { font-size: var(--qm-text-xl); font-weight: 700; color: var(--color-secondary); }
.addr { font-size: var(--qm-text-lg); margin-top: 8px; }
.assignee { margin-top: 6px; color: var(--ink-2); }
.actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(72px, 1fr)); gap: 8px; margin-top: 14px; }
.act { display: grid; justify-items: center; gap: 4px; padding: 8px 6px; min-height: 64px; background: var(--bg); border-radius: var(--qm-radius-lg); font-size: var(--qm-text-sm); font-weight: 700; color: var(--blue); }
.act span { font-size: var(--qm-text-xl); }
.total-row { background: var(--bg); font-size: var(--qm-text-lg); }
.list-row:disabled { opacity: .45; }
</style>
