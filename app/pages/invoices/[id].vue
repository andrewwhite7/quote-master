<script setup lang="ts">
// Invoice made from a job. "Record payment" takes the full amount (partial
// payments are v2) and marks the invoice and its job Paid.
import type { PaymentMethod } from '~/utils/types'
import { invoiceLabel, methodLabel, PAYMENT_METHODS } from '~/utils/jobs'
import { money } from '~/utils/helpers'
import { memberLabel } from '~/composables/useTeam'

definePageMeta({ layout: false })
const route = useRoute()
const router = useRouter()
const { state, sync, recordPayment, deleteInvoice } = useStore()
const api = useApi()
const { can } = useSession()
const { session } = useSession()
const { members } = useTeam()
const toast = useToast()

const inv = computed(() => state.invoices.find((i) => i.id === route.params.id))
const job = computed(() => inv.value ? state.jobs.find((j) => j.id === inv.value!.jobId) : undefined)
const fmt = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const recordedBy = computed(() => {
  const by = inv.value?.payment?.by
  if (!by) return ''
  if (by === 'stripe') return 'Stripe (paid online)'
  if (by === session.member?.userId) return 'you'
  const m = members.value.find((x) => x.userId === by)
  return m ? memberLabel(m) : 'a team member'
})

// ---- record payment
const paying = ref(route.query.pay === '1' && inv.value?.status === 'unpaid')
const method = ref<PaymentMethod | ''>('')
const amount = ref<number | string>(inv.value?.total ?? 0)
const error = ref('')
watch(paying, (open) => { if (open) { error.value = ''; amount.value = inv.value?.total ?? 0 } })
// ---- customer pay link and email
const linkBusy = ref(false)
const payUrl = ref('')
async function getLink() {
  if (payUrl.value) return payUrl.value
  await sync.run() // the server needs the invoice
  const r = await api<{ url: string }>('/api/invoices/link', 'POST', { orgId: session.member!.orgId, invoiceId: inv.value!.id })
  payUrl.value = r.url
  return r.url
}
async function copyPayLink() {
  linkBusy.value = true
  try {
    const url = await getLink()
    if (navigator.share) { try { await navigator.share({ title: `Invoice ${invoiceLabel(inv.value!.number)}`, url }) } catch { /* cancelled */ } }
    else { await navigator.clipboard.writeText(url); toast.show('Pay link copied') }
  } catch (e) { toast.show((e as Error).message) } finally { linkBusy.value = false }
}
async function emailInvoice() {
  linkBusy.value = true
  try {
    await sync.run()
    const r = await api<{ to: string, url: string }>('/api/invoices/email', 'POST', { orgId: session.member!.orgId, invoiceId: inv.value!.id })
    payUrl.value = r.url
    toast.show(`${inv.value!.status === 'paid' ? 'Receipt' : 'Invoice'} emailed to ${r.to}`)
  } catch (e) { toast.show((e as Error).message) } finally { linkBusy.value = false }
}
const hasEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inv.value?.customer.email.trim() ?? ''))

// Paid: ask first, in the app (browser pop-ups can be blocked, and then the
// tap silently did nothing).
const confirmingDelete = ref(false)
function remove() {
  if (inv.value?.status === 'paid') { confirmingDelete.value = true; return }
  doRemove()
}
function doRemove() {
  confirmingDelete.value = false
  const i = inv.value!
  const jobId = i.jobId
  const undo = deleteInvoice(i.id)
  router.replace(state.jobs.some((j) => j.id === jobId) ? `/jobs/${jobId}` : '/jobs')
  toast.show(`Invoice ${invoiceLabel(i.number)} deleted`, { label: 'Undo', run: undo })
}
function pay() {
  const i = inv.value
  if (!i) return
  error.value = ''
  const a = Math.round(Number(amount.value) * 100) / 100
  if (!method.value) { error.value = 'Pick how they paid.'; return }
  if (!Number.isFinite(a) || a <= 0) { error.value = 'Enter the amount paid.'; return }
  if (Math.abs(a - i.total) >= 0.005) { error.value = `Partial payments aren’t supported yet. Enter the full ${money(i.total)}.`; return }
  recordPayment(i, method.value, a, session.member?.userId ?? '')
  paying.value = false
  toast.show(`Paid · ${money(a)} by ${methodLabel(method.value)}`)
  if (route.query.pay) router.replace({ query: {} })
}
</script>

<template>
  <div v-if="inv">
    <header class="topbar">
      <div class="side"><button class="btn ghost sm" style="padding-left:4px" @click="job ? router.push(`/jobs/${job.id}`) : router.back()">‹ {{ job ? 'Job' : 'Back' }}</button></div>
      <h1>Invoice {{ invoiceLabel(inv.number) }}</h1>
      <div class="side end" />
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px)">
      <div class="card head">
        <div class="row">
          <span class="chip big-chip" :class="inv.status" data-testid="invoice-status">{{ inv.status === 'paid' ? 'Paid' : 'Unpaid' }}</span>
          <span class="spacer" />
          <span class="muted">{{ fmt(inv.createdAt) }}</span>
        </div>
        <div class="amount tabular" data-testid="invoice-total">{{ money(inv.total) }}</div>
        <div class="bill">
          <strong>{{ inv.customer.name }}</strong>
          <div v-if="inv.serviceAddress" class="muted">{{ inv.serviceAddress }}</div>
          <div v-if="inv.customer.phone || inv.customer.email" class="muted">{{ [inv.customer.phone, inv.customer.email].filter(Boolean).join(' · ') }}</div>
        </div>
        <button v-if="inv.status === 'unpaid'" class="btn green block next" @click="paying = true">Record payment</button>
        <div v-else-if="inv.payment" class="paid-banner">
          ✓ Paid {{ money(inv.payment.amount) }} by {{ methodLabel(inv.payment.method) }}
          <div class="paid-sub">{{ fmt(inv.payment.at) }}<template v-if="recordedBy"> · recorded by {{ recordedBy }}</template></div>
        </div>
      </div>

      <p v-if="inv.stripeDuplicates?.length" class="warn-box" role="alert" style="margin-top:12px">
        ⚠️ Paid twice: {{ inv.stripeDuplicates.length }} extra card payment{{ inv.stripeDuplicates.length > 1 ? 's' : '' }} came in through Stripe after this was already paid ({{ inv.stripeDuplicates.map((d) => money(d.amount)).join(', ') }}). Refund it in the Stripe dashboard.
      </p>
      <div class="section-title">Send to customer</div>
      <div class="list">
        <button class="list-row" :disabled="linkBusy || !hasEmail" @click="emailInvoice">
          <span class="ico">✉</span>
          <span class="grow"><strong>{{ inv.status === 'paid' ? 'Email receipt' : 'Email invoice with Pay button' }}</strong><div class="sub">{{ hasEmail ? inv.customer.email : 'Add the customer’s email on the job first' }}</div></span>
        </button>
        <button class="list-row" :disabled="linkBusy" @click="copyPayLink">
          <span class="ico">🔗</span>
          <span class="grow"><strong>Share or copy pay link</strong><div class="sub">{{ payUrl || 'They can pay by card from it, no account' }}</div></span>
        </button>
      </div>
      <div class="section-title">Items</div>
      <div class="list">
        <div v-if="inv.description" class="list-row muted" style="white-space:pre-line">{{ inv.description }}</div>
        <div v-for="it in inv.items" :key="it.id" class="list-row">
          <span class="grow">{{ it.name }}<span v-if="it.qty !== 1" class="muted"> × {{ it.qty }}</span></span>
          <span class="tabular">{{ money(it.qty * it.price) }}</span>
        </div>
        <div class="list-row total-row"><strong class="grow">Total</strong><strong class="tabular">{{ money(inv.total) }}</strong></div>
      </div>
      <button v-if="can.manage" class="btn danger block" style="margin-top:28px" @click="remove">Delete invoice</button>
      <p v-if="can.manage" class="muted" style="font-size:13px;margin:6px 4px 0;text-align:center">For mistakes and tests. The job goes back to Completed.</p>
    </div>

    <div v-if="confirmingDelete" class="sheet-backdrop" @click.self="confirmingDelete = false">
      <div class="sheet" role="alertdialog" aria-labelledby="del-h">
        <div class="grab" />
        <h2 id="del-h" style="font-size:21px;margin:4px 0 8px">Delete a paid invoice?</h2>
        <p style="margin:0 0 16px;color:var(--ink-2)">{{ invoiceLabel(inv.number) }} was paid {{ money(inv.payment?.amount ?? inv.total) }}{{ inv.payment?.method === 'card' ? ' by card through Stripe' : '' }}. Deleting removes it from Paid this month and puts the job back to Completed.{{ inv.payment?.method === 'card' ? ' It doesn’t refund the customer; do that in Stripe.' : '' }}</p>
        <button class="btn danger block" style="min-height:54px" @click="doRemove">Delete invoice</button>
        <button class="btn block" style="margin-top:8px;min-height:54px" @click="confirmingDelete = false">Keep it</button>
      </div>
    </div>
    <div v-if="paying" class="sheet-backdrop" @click.self="paying = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Record payment</h2><button class="btn ghost sm" @click="paying = false">Cancel</button></div>
        <div class="field"><span>How did they pay?</span>
          <div class="methods" role="radiogroup" aria-label="Payment method">
            <button v-for="m in PAYMENT_METHODS" :key="m.id" type="button" role="radio" :aria-checked="method === m.id" class="method" :class="{ on: method === m.id }" @click="method = m.id">{{ m.label }}</button>
          </div>
        </div>
        <label class="field" style="margin-top:14px"><span>Amount</span><input v-model="amount" class="input amount-in tabular" type="number" inputmode="decimal" step="0.01" min="0" aria-label="Amount"></label>
        <p class="muted" style="font-size:14px;margin:6px 2px 0">Full payment of {{ money(inv.total) }}. Partial payments come later.</p>
        <p v-if="error" class="err" role="alert">{{ error }}</p>
        <button class="btn green block next" style="margin-top:16px" @click="pay">Mark paid</button>
      </div>
    </div>
  </div>
  <div v-else class="page empty"><h2>Invoice not found</h2><NuxtLink to="/jobs" class="btn" style="margin-top:12px">Back to jobs</NuxtLink></div>
</template>

<style scoped>
.head { padding: 18px; margin-top: 4px; }
.chip { text-transform: none; }
.big-chip { height: 32px; font-size: 15px; padding: 0 14px; }
.amount { font-size: 40px; font-weight: 800; letter-spacing: -.02em; color: var(--navy); margin: 12px 0 6px; }
.bill { display: grid; gap: 2px; margin-bottom: 16px; }
.next { min-height: 68px; font-size: 20px; font-weight: 800; border-radius: 16px; }
.paid-banner { padding: 16px; border-radius: 16px; background: var(--green-soft); color: var(--green); font-size: 19px; font-weight: 800; text-align: center; }
.paid-sub { font-size: 14px; font-weight: 600; margin-top: 4px; }
.methods { display: grid; grid-template-columns: repeat(auto-fit, minmax(96px, 1fr)); gap: 8px; }
.method { min-height: 60px; border-radius: 14px; border: 2px solid var(--line); background: #fff; font-size: 17px; font-weight: 700; color: var(--ink-2); }
.method.on { border-color: var(--green); background: var(--green-soft); color: var(--green); }
.amount-in { font-size: 24px; font-weight: 700; }
.err { color: var(--red); font-weight: 600; margin: 10px 2px 0; }
.total-row { background: var(--bg); font-size: 17px; }
.ico { width: 36px; height: 36px; border-radius: 10px; background: var(--bg); display: grid; place-items: center; font-size: 18px; flex: 0 0 36px; }
.list-row:disabled { opacity: .45; }
</style>
