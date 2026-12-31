<script setup lang="ts">
// Quotes, customers, and jobs deleted in the last 30 days, from the database.
// Restoring one brings it back on every device at the next sync.
import type { Invoice, Job, Quote, SavedCustomer } from '~/utils/types'
import { money, optionTotal } from '~/utils/helpers'
import { dayLabel, invoiceDeletedWithJob, invoiceLabel } from '~/utils/jobs'
import { findCustomer, pickDetails } from '~/utils/customers'

const supabase = useSupabaseClient()
const { session } = useSession()
const { sync, state } = useStore()
const { show } = useAppToast()
const me = session.member!

interface QuoteRow { id: string, number: number, data: Quote, updated_at: string }
interface CustomerRow { id: string, data: SavedCustomer, updated_at: string }
interface JobRow { id: string, data: Job, updated_at: string }
interface InvoiceRow { id: string, number: number, data: Invoice, updated_at: string }
const quoteRows = ref<QuoteRow[]>([])
const customerRows = ref<CustomerRow[]>([])
const jobRows = ref<JobRow[]>([])
const invoiceRows = ref<InvoiceRow[]>([])
const loading = ref(true)
const error = ref('')
const busy = ref('')
const online = ref(typeof navigator === 'undefined' ? true : navigator.onLine)
const OFFLINE = "You're offline. Reconnect, then restore again."
let reachTimer: ReturnType<typeof setInterval> | undefined
let reachSeq = 0

function browserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

/** DevTools offline and some phones leave navigator.onLine true while requests fail. */
async function serverReachable() {
  if (browserOffline()) return false
  try {
    const res = await fetch(`/api/version?t=${Date.now()}`, { cache: 'no-store', signal: AbortSignal.timeout(2000) })
    return res.ok
  } catch {
    return false
  }
}

async function refreshReachability() {
  const seq = ++reachSeq
  const reachable = await serverReachable()
  if (seq !== reachSeq) return reachable
  const cameBack = !online.value && reachable
  online.value = reachable
  if (cameBack) void load()
  return reachable
}

function onOffline() {
  reachSeq++
  online.value = false
}
function onOnline() { void refreshReachability() }

onMounted(() => {
  addEventListener('online', onOnline)
  addEventListener('offline', onOffline)
  void refreshReachability()
  reachTimer = setInterval(() => { void refreshReachability() }, 3000)
})
onBeforeUnmount(() => {
  removeEventListener('online', onOnline)
  removeEventListener('offline', onOffline)
  clearInterval(reachTimer)
})
watch(() => sync.status.state, () => { void refreshReachability() })

function restoreProblem(err: unknown) {
  const text = err instanceof Error
    ? err.message
    : err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : String(err ?? '')
  if (!online.value || browserOffline() || sync.knownOffline() || /failed to fetch|networkerror|load failed/i.test(text)) {
    return OFFLINE
  }
  return text || 'Could not restore that item. Try again.'
}

function withTimeout<T>(work: PromiseLike<T>, ms = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(!online.value || browserOffline() || sync.knownOffline() ? 'Failed to fetch' : 'Restore timed out. Try again.')), ms)
    Promise.resolve(work).then((value) => { clearTimeout(timer); resolve(value) }, (err) => { clearTimeout(timer); reject(err) })
  })
}

async function guardRestore() {
  if (!online.value || browserOffline() || !(await serverReachable())) {
    online.value = false
    show(OFFLINE)
    return false
  }
  return true
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    // A record deleted a moment ago may not have uploaded yet: send it first.
    // The list itself still loads when the browser reports offline, so a
    // reconnect can refresh it and a stubbed test can still read the rows.
    await withTimeout((async () => {
      if (!browserOffline()) await sync.run().catch(() => {})
      const since = new Date(Date.now() - 30 * 864e5).toISOString()
      const [quotes, customers, jobs, invoices] = await Promise.all([
        supabase.from('quotes').select('id, number, data, updated_at')
          .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }),
        supabase.from('customers').select('id, data, updated_at')
          .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }),
        supabase.from('jobs').select('id, data, updated_at')
          .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }),
        supabase.from('invoices').select('id, number, data, updated_at')
          .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }),
      ])
      const fail = quotes.error || customers.error || jobs.error || invoices.error
      if (fail) throw fail
      quoteRows.value = (quotes.data ?? []) as QuoteRow[]
      customerRows.value = (customers.data ?? []) as CustomerRow[]
      jobRows.value = (jobs.data ?? []) as JobRow[]
      invoiceRows.value = (invoices.data ?? []) as InvoiceRow[]
    })())
    loading.value = false
  } catch (err) {
    loading.value = false
    const reachable = await serverReachable()
    online.value = reachable
    error.value = reachable ? restoreProblem(err) : OFFLINE
  }
}
onMounted(load)

async function restoreQuote(r: QuoteRow) {
  if (!(await guardRestore())) return
  busy.value = r.id
  try {
    const { error: e } = await withTimeout(supabase.from('quotes').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id))
    busy.value = ''
    if (e) { show(restoreProblem(e)); return }
    quoteRows.value = quoteRows.value.filter((x) => x.id !== r.id)
    await sync.run()
    show(`Quote #${r.number} restored`)
  } catch (err) {
    busy.value = ''
    show(restoreProblem(err))
  }
}

async function restoreCustomerRecord(id: string) {
  const { error: e } = await supabase.from('customers').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', id)
  if (e) throw e
  const { data: gear } = await supabase.from('equipment').select('id, data').eq('org_id', me.orgId).eq('deleted', true)
  const ids = ((gear ?? []) as Array<{ id: string, data?: { customerId?: string } }>)
    .filter((row) => row.data?.customerId === id)
    .map((row) => row.id)
  if (ids.length) {
    const { error: gearErr } = await supabase.from('equipment').update({ deleted: false } as never).eq('org_id', me.orgId).in('id', ids)
    if (gearErr) throw gearErr
  }
}

async function restoreCustomer(r: CustomerRow) {
  if (!(await guardRestore())) return
  busy.value = r.id
  try {
    await withTimeout(restoreCustomerRecord(r.id))
  } catch (err) {
    busy.value = ''
    show(restoreProblem(err))
    return
  }
  busy.value = ''
  customerRows.value = customerRows.value.filter((x) => x.id !== r.id)
  await sync.run()
  show(`${r.data.name || 'Customer'} restored`)
}

async function restoreJobCustomer(job: Job) {
  const customerId = job.customerId
  if (customerId) {
    const { data, error: readErr } = await supabase.from('customers').select('id, deleted').eq('org_id', me.orgId).eq('id', customerId).maybeSingle()
    if (readErr) throw readErr
    if ((data as { deleted?: boolean } | null)?.deleted) await restoreCustomerRecord(customerId)
    return customerId
  }
  const details = pickDetails(job.customer)
  const { data: deletedCustomers, error: listErr } = await supabase.from('customers').select('id, data, deleted')
    .eq('org_id', me.orgId).eq('deleted', true)
  if (listErr) throw listErr
  const saved = ((deletedCustomers ?? []) as Array<{ id: string, data: SavedCustomer }>).map((row) => ({ ...row.data, id: row.id }))
  const match = findCustomer(saved, details)
  if (!match) return ''
  await restoreCustomerRecord(match.id)
  return match.id
}

async function relinkJobInvoice(jobId: string, invoiceId: string, invoiceStatus?: string) {
  const { data: job, error: readErr } = await supabase.from('jobs').select('id, data, deleted').eq('org_id', me.orgId).eq('id', jobId).maybeSingle()
  if (readErr) throw readErr
  const row = job as { data?: Job, deleted?: boolean } | null
  if (!row?.data || row.deleted) return
  const status = invoiceStatus === 'paid' ? 'paid' : 'invoiced'
  if (row.data.invoiceId !== invoiceId) {
    const { error: linkErr } = await supabase.from('jobs').update({
      data: { ...row.data, invoiceId, status, updatedAt: new Date().toISOString() },
    } as never).eq('org_id', me.orgId).eq('id', jobId)
    if (linkErr) throw linkErr
  }
  const local = state.jobs.find((job) => job.id === jobId)
  if (local) {
    local.invoiceId = invoiceId
    local.status = status
  }
}

async function restoreJob(r: JobRow) {
  if (!(await guardRestore())) return false
  busy.value = r.id
  try {
    await withTimeout((async () => {
    const customerId = await restoreJobCustomer(r.data)
    if (customerId && r.data.customerId !== customerId) {
      const { error: linkErr } = await supabase.from('jobs').update({ data: { ...r.data, customerId } } as never).eq('org_id', me.orgId).eq('id', r.id)
      if (linkErr) throw linkErr
      r.data.customerId = customerId
    }
    const { error: e } = await supabase.from('jobs').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id)
    if (e) throw e
    // Deleting a job also deletes its invoice. Bring that invoice back only when
    // it was deleted with the job. An invoice deleted on its own stays deleted.
    const invoiceId = r.data.invoiceId
    if (invoiceId) {
      const { data: inv, error: invRead } = await supabase.from('invoices').select('id, deleted, updated_at')
        .eq('org_id', me.orgId).eq('id', invoiceId).maybeSingle()
      if (invRead) throw invRead
      const invoice = inv as { deleted?: boolean, updated_at?: string } | null
      if (invoice?.deleted && invoiceDeletedWithJob(r.updated_at, invoice.updated_at || '')) {
        const { error: invErr } = await supabase.from('invoices').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', invoiceId)
        if (invErr) throw invErr
        invoiceRows.value = invoiceRows.value.filter((x) => x.id !== invoiceId)
      }
      if (invoice && !invoice.deleted) await relinkJobInvoice(r.id, invoiceId)
      }
    })())
  } catch (err) {
    busy.value = ''
    show(restoreProblem(err))
    return false
  }
  busy.value = ''
  jobRows.value = jobRows.value.filter((x) => x.id !== r.id)
  if (r.data.customerId) customerRows.value = customerRows.value.filter((x) => x.id !== r.data.customerId)
  await sync.run()
  show('Job restored')
  return true
}

async function restoreInvoice(r: InvoiceRow) {
  if (!(await guardRestore())) return
  busy.value = r.id
  try {
    await withTimeout((async () => {
      const jobId = r.data.jobId
      if (jobId) {
        const { data: job, error: jobRead } = await supabase.from('jobs').select('id, deleted, data, updated_at').eq('org_id', me.orgId).eq('id', jobId).maybeSingle()
        if (jobRead) throw jobRead
        const row = job as { deleted?: boolean, data?: Job, updated_at?: string } | null
        if (row?.deleted) {
          const ok = await restoreJob({ id: jobId, data: row.data ?? (r.data as unknown as Job), updated_at: row.updated_at || r.updated_at })
          if (!ok) throw new Error('Could not restore that item. Try again.')
        }
      }
      const { error: e } = await supabase.from('invoices').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id)
      if (e) throw e
      if (jobId) await relinkJobInvoice(jobId, r.id, r.data.status)
    })())
    busy.value = ''
    invoiceRows.value = invoiceRows.value.filter((x) => x.id !== r.id)
    await sync.run()
    show(`${invoiceLabel(r.number)} restored`)
  } catch (err) {
    busy.value = ''
    show(restoreProblem(err))
  }
}

const range = (q: Quote) => {
  const t = (q.options ?? []).map(optionTotal)
  if (!t.length) return ''
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`
}
const daysLeft = (at: string) => Math.max(0, 30 - Math.floor((Date.now() - Date.parse(at)) / 864e5))
const empty = computed(() => !quoteRows.value.length && !customerRows.value.length && !jobRows.value.length && !invoiceRows.value.length)
const jobLabel = (j: Job) => j.customer?.name?.trim() || j.serviceAddress?.trim() || 'Job'
</script>

<template>
  <div>
    <header class="topbar">
      <div class="side"><NuxtLink to="/quotes" class="btn ghost sm" style="padding-left:4px">‹ Quotes</NuxtLink></div>
      <h1>Recently deleted</h1>
      <div class="side end" />
    </header>
    <div class="page">
      <p class="muted" style="margin:4px 4px 14px;font-size:14px">Deleted quotes, customers, jobs, and invoices stay here for 30 days. Older ones are kept in your records but no longer listed.</p>
      <p v-if="!online" class="muted">You're offline. Reconnect, then restore again.</p>
      <p v-if="error" class="muted">{{ error }} <button class="btn sm" type="button" @click="load">Try again</button></p>
      <div v-else-if="loading" class="muted" style="padding:20px 4px">Loading…</div>
      <div v-else-if="empty" class="card empty"><h2>Nothing here</h2><p class="muted" style="margin:0">No quotes, customers, jobs, or invoices deleted in the last 30 days.</p></div>
      <div v-else class="list">
        <div v-for="r in customerRows" :key="`c-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.name || 'No name' }}</strong>
            <div class="sub">Customer · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="!online || busy === r.id" @click="restoreCustomer(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
        <div v-for="r in jobRows" :key="`j-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ jobLabel(r.data) }}</strong>
            <div class="sub">Job · {{ r.data.scheduledDate ? dayLabel(r.data.scheduledDate) : 'Not scheduled' }} · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="!online || busy === r.id" @click="restoreJob(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
        <div v-for="r in invoiceRows" :key="`i-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.customer?.name || 'No name' }}</strong>
            <div class="sub">{{ invoiceLabel(r.number) }} · Invoice · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="!online || busy === r.id" @click="restoreInvoice(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
        <div v-for="r in quoteRows" :key="`q-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.customer?.name || 'No name' }}</strong>
            <div class="sub">#{{ r.number }} · {{ r.data.title }} · {{ range(r.data) }} · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="!online || busy === r.id" @click="restoreQuote(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>
