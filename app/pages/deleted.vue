<script setup lang="ts">
// Quotes, customers, and jobs deleted in the last 30 days, from the database.
// Restoring one brings it back on every device at the next sync.
import type { Invoice, Job, Quote, SavedCustomer } from '~/utils/types'
import { money, optionTotal } from '~/utils/helpers'
import { dayLabel, invoiceDeletedWithJob, invoiceLabel } from '~/utils/jobs'
import { reconcileRestoredJob, relinkRestoredInvoice, settleRestoredJob } from '~/utils/deletedSettle'
import { findCustomer, pickDetails } from '~/utils/customers'
import {
  LOAD_TIMEOUT,
  OFFLINE_RESTORE,
  RESTORE_TIMEOUT,
  invoiceRelinkConflictMessage,
  restoreIsOffline,
  restoreLanded,
  restoreProblem,
  withRestoreTimeout,
} from '~/utils/deletedRestore'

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
const loadedOnce = ref(false)
const online = ref(true)
const restoreDisabled = computed(() => !online.value || !!busy.value)

let loadGen = 0
let loadAbort: AbortController | null = null
let restoreAbort: AbortController | null = null
let onlineTimer: ReturnType<typeof setInterval> | undefined

function browserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

function deviceOffline() {
  return restoreIsOffline({
    onLine: typeof navigator === 'undefined' ? true : navigator.onLine,
    fetchFailed: !online.value,
  })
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

let reachSeq = 0
async function refreshReachability() {
  const seq = ++reachSeq
  const reachable = await serverReachable()
  if (seq !== reachSeq) return reachable
  const cameBack = !online.value && reachable
  // A reachable /api/version is enough to restore. Sync can still say offline
  // for a moment after the browser comes back, and that must not keep Restore disabled.
  online.value = reachable
  if (cameBack && online.value) void load()
  return online.value
}

function markFetchFailed() {
  void sync.noteOffline()
  online.value = false
}

function signed<Q>(query: Q, signal?: AbortSignal): Q {
  if (!signal || !query || typeof query !== 'object' || !('abortSignal' in query)) return query
  return (query as { abortSignal: (signal: AbortSignal) => Q }).abortSignal(signal)
}

function restoreProblemNow(err: unknown) {
  return restoreProblem(err, deviceOffline())
}

async function load() {
  const gen = ++loadGen
  loadAbort?.abort()
  const ac = new AbortController()
  loadAbort = ac
  // Keep loading even when the browser reports offline. A stubbed test can
  // still read the rows, a hung request still times out, and reconnect reloads.
  // Do not replace an already drawn list with Loading, and do not sit on
  // Loading when the browser already reports offline.
  if (browserOffline()) online.value = false
  loading.value = !browserOffline() && !loadedOnce.value
  error.value = ''
  try {
    await withRestoreTimeout(async (signal) => {
      if (!browserOffline()) await sync.run().catch(() => {})
      const since = new Date(Date.now() - 30 * 864e5).toISOString()
      const [quotes, customers, jobs, invoices] = await Promise.all([
        signed(supabase.from('quotes').select('id, number, data, updated_at')
          .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }), signal),
        signed(supabase.from('customers').select('id, data, updated_at')
          .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }), signal),
        signed(supabase.from('jobs').select('id, data, updated_at')
          .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }), signal),
        signed(supabase.from('invoices').select('id, number, data, updated_at')
          .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }), signal),
      ])
      if (gen !== loadGen) return
      const fail = quotes.error || customers.error || jobs.error || invoices.error
      if (fail) throw fail
      quoteRows.value = (quotes.data ?? []) as QuoteRow[]
      customerRows.value = (customers.data ?? []) as CustomerRow[]
      jobRows.value = (jobs.data ?? []) as JobRow[]
      invoiceRows.value = (invoices.data ?? []) as InvoiceRow[]
      loadedOnce.value = true
    }, 8000, deviceOffline, LOAD_TIMEOUT, ac.signal)
    if (gen !== loadGen) return
    loading.value = false
  } catch (err) {
    if (gen !== loadGen) return
    loading.value = false
    const reachable = await serverReachable()
    online.value = reachable
    if (!online.value || restoreProblemNow(err) === OFFLINE_RESTORE) {
      markFetchFailed()
      error.value = ''
      return
    }
    error.value = restoreProblemNow(err) || LOAD_TIMEOUT
  }
}

async function rowDeleted(table: 'quotes' | 'customers' | 'jobs' | 'invoices', id: string, signal?: AbortSignal) {
  const { data, error: readErr } = await signed(supabase.from(table).select('deleted').eq('org_id', me.orgId).eq('id', id), signal).maybeSingle()
  if (readErr) throw readErr
  return (data as { deleted?: boolean } | null)?.deleted
}

function beginRestore() {
  restoreAbort?.abort()
  restoreAbort = new AbortController()
  return restoreAbort
}

async function reconcileRestored(table: 'quotes' | 'customers' | 'jobs' | 'invoices', id: string) {
  try {
    return await withRestoreTimeout((signal) => rowDeleted(table, id, signal).then(restoreLanded), 8000, deviceOffline)
  } catch {
    return false
  }
}

async function guardRestore() {
  if (browserOffline() || !online.value || !(await serverReachable())) {
    online.value = false
    show(OFFLINE_RESTORE)
    return false
  }
  return true
}

async function restoreQuote(r: QuoteRow) {
  if (!(await guardRestore())) return
  busy.value = r.id
  const ac = beginRestore()
  try {
    const already = await withRestoreTimeout((signal) => rowDeleted('quotes', r.id, signal).then(restoreLanded), 8000, deviceOffline, RESTORE_TIMEOUT, ac.signal)
    if (already) {
      quoteRows.value = quoteRows.value.filter((x) => x.id !== r.id)
      show(`Quote #${r.number} restored`)
      return
    }
    await withRestoreTimeout(async (signal) => {
      const { error: e } = await signed(supabase.from('quotes').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id), signal)
      if (e) throw e
    }, 8000, deviceOffline, RESTORE_TIMEOUT, ac.signal)
    quoteRows.value = quoteRows.value.filter((x) => x.id !== r.id)
    await sync.run()
    show(`Quote #${r.number} restored`)
  } catch (err) {
    if (await reconcileRestored('quotes', r.id)) {
      quoteRows.value = quoteRows.value.filter((x) => x.id !== r.id)
      await sync.run().catch(() => {})
      show(`Quote #${r.number} restored`)
      return
    }
    if (restoreProblemNow(err) === OFFLINE_RESTORE) markFetchFailed()
    show(restoreProblemNow(err))
  } finally {
    busy.value = ''
    restoreAbort = null
  }
}

async function restoreCustomerRecord(id: string, signal?: AbortSignal) {
  const { error: e } = await signed(supabase.from('customers').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', id), signal)
  if (e) throw e
  const { data: gear, error: gearRead } = await signed(supabase.from('equipment').select('id, data').eq('org_id', me.orgId).eq('deleted', true), signal)
  if (gearRead) throw gearRead
  const ids = ((gear ?? []) as Array<{ id: string, data?: { customerId?: string } }>)
    .filter((row) => row.data?.customerId === id)
    .map((row) => row.id)
  if (ids.length) {
    const { error: gearErr } = await signed(supabase.from('equipment').update({ deleted: false } as never).eq('org_id', me.orgId).in('id', ids), signal)
    if (gearErr) throw gearErr
  }
}

async function restoreCustomer(r: CustomerRow) {
  if (!(await guardRestore())) return
  busy.value = r.id
  const ac = beginRestore()
  try {
    const already = await withRestoreTimeout((signal) => rowDeleted('customers', r.id, signal).then(restoreLanded), 8000, deviceOffline, RESTORE_TIMEOUT, ac.signal)
    if (already) {
      customerRows.value = customerRows.value.filter((x) => x.id !== r.id)
      show(`${r.data.name || 'Customer'} restored`)
      return
    }
    await withRestoreTimeout((signal) => restoreCustomerRecord(r.id, signal), 8000, deviceOffline, RESTORE_TIMEOUT, ac.signal)
    customerRows.value = customerRows.value.filter((x) => x.id !== r.id)
    await sync.run()
    show(`${r.data.name || 'Customer'} restored`)
  } catch (err) {
    if (await reconcileRestored('customers', r.id)) {
      customerRows.value = customerRows.value.filter((x) => x.id !== r.id)
      await sync.run().catch(() => {})
      show(`${r.data.name || 'Customer'} restored`)
      return
    }
    if (restoreProblemNow(err) === OFFLINE_RESTORE) markFetchFailed()
    show(restoreProblemNow(err))
  } finally {
    busy.value = ''
    restoreAbort = null
  }
}

async function restoreJobCustomer(job: Job, signal?: AbortSignal) {
  const customerId = job.customerId
  if (customerId) {
    const { data, error: readErr } = await signed(supabase.from('customers').select('id, deleted').eq('org_id', me.orgId).eq('id', customerId), signal).maybeSingle()
    if (readErr) throw readErr
    if ((data as { deleted?: boolean } | null)?.deleted) await restoreCustomerRecord(customerId, signal)
    return customerId
  }
  const details = pickDetails(job.customer)
  const { data: deletedCustomers, error: listErr } = await signed(supabase.from('customers').select('id, data, deleted')
    .eq('org_id', me.orgId).eq('deleted', true), signal)
  if (listErr) throw listErr
  const saved = ((deletedCustomers ?? []) as Array<{ id: string, data: SavedCustomer }>).map((row) => ({ ...row.data, id: row.id }))
  const match = findCustomer(saved, details)
  if (!match) return ''
  await restoreCustomerRecord(match.id, signal)
  return match.id
}

async function relinkJobInvoice(jobId: string, invoiceId: string, invoiceStatus?: string, signal?: AbortSignal) {
  const { data: job, error: readErr } = await signed(supabase.from('jobs').select('id, data, deleted').eq('org_id', me.orgId).eq('id', jobId), signal).maybeSingle()
  if (readErr) throw readErr
  const row = job as { data?: Job, deleted?: boolean } | null
  if (!row?.data || row.deleted) return 'missing' as const
  const decision = await relinkRestoredInvoice({
    readJob: async () => row,
    writeJobLink: async (_jobId, data, writeSignal) => {
      const { error: linkErr } = await signed(supabase.from('jobs').update({ data } as never).eq('org_id', me.orgId).eq('id', jobId), writeSignal)
      if (linkErr) throw linkErr
    },
  }, jobId, invoiceId, invoiceStatus, signal)
  if (decision === 'missing' || decision === 'conflict') return decision
  const status = invoiceStatus === 'paid' ? 'paid' : 'invoiced'
  const local = state.jobs.find((job) => job.id === jobId)
  if (local) {
    local.invoiceId = invoiceId
    local.status = status
  }
  return decision
}

async function restoreJobRecord(r: JobRow, signal?: AbortSignal) {
  const customerId = await restoreJobCustomer(r.data, signal)
  if (customerId && r.data.customerId !== customerId) {
    const { error: linkErr } = await signed(supabase.from('jobs').update({ data: { ...r.data, customerId } } as never).eq('org_id', me.orgId).eq('id', r.id), signal)
    if (linkErr) throw linkErr
    r.data.customerId = customerId
  }
  const { error: e } = await signed(supabase.from('jobs').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id), signal)
  if (e) throw e
  // Deleting a job also deletes its invoice. Bring that invoice back only when
  // it was deleted with the job. An invoice deleted on its own stays deleted.
  const invoiceId = r.data.invoiceId
  if (invoiceId) {
    const { data: inv, error: invRead } = await signed(supabase.from('invoices').select('id, deleted, updated_at')
      .eq('org_id', me.orgId).eq('id', invoiceId), signal).maybeSingle()
    if (invRead) throw invRead
    const invoice = inv as { deleted?: boolean, updated_at?: string } | null
    if (invoice?.deleted && invoiceDeletedWithJob(r.updated_at, invoice.updated_at || '')) {
      const { error: invErr } = await signed(supabase.from('invoices').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', invoiceId), signal)
      if (invErr) throw invErr
      invoiceRows.value = invoiceRows.value.filter((x) => x.id !== invoiceId)
    }
    if (invoice && !invoice.deleted) await relinkJobInvoice(r.id, invoiceId, undefined, signal)
  }
}

async function invoiceState(invoiceId: string, signal?: AbortSignal) {
  const { data, error: readErr } = await signed(supabase.from('invoices').select('id, deleted, updated_at')
    .eq('org_id', me.orgId).eq('id', invoiceId), signal).maybeSingle()
  if (readErr) throw readErr
  return data as { deleted?: boolean, updated_at?: string } | null
}

function jobSettleStore() {
  return {
    jobDeleted: (id: string, signal?: AbortSignal) => rowDeleted('jobs', id, signal),
    invoiceState: (invoiceId: string, signal?: AbortSignal) => invoiceState(invoiceId, signal),
    restoreInvoice: async (invoiceId: string, signal?: AbortSignal) => {
      const { error: invErr } = await signed(supabase.from('invoices').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', invoiceId), signal)
      if (invErr) throw invErr
    },
  }
}

async function settleJobRestore(r: JobRow) {
  return withRestoreTimeout((signal) => settleRestoredJob(jobSettleStore(), r, signal), 8000, deviceOffline)
}

async function reconcileJobRestore(r: JobRow) {
  try {
    return await withRestoreTimeout((signal) => reconcileRestoredJob(jobSettleStore(), r, signal), 8000, deviceOffline)
  } catch {
    return false
  }
}

async function restoreJob(r: JobRow) {
  if (!(await guardRestore())) return false
  busy.value = r.id
  const ac = beginRestore()
  try {
    const already = await withRestoreTimeout((signal) => rowDeleted('jobs', r.id, signal).then(restoreLanded), 8000, deviceOffline, RESTORE_TIMEOUT, ac.signal)
    if (already && await settleJobRestore(r)) {
      await load()
      show('Job restored')
      return true
    }
    await withRestoreTimeout((signal) => restoreJobRecord(r, signal), 8000, deviceOffline, RESTORE_TIMEOUT, ac.signal)
    if (!(await settleJobRestore(r))) throw new Error('Could not restore that item. Try again.')
    await sync.run()
    await load()
    show('Job restored')
    return true
  } catch (err) {
    if (await reconcileJobRestore(r)) {
      await sync.run().catch(() => {})
      await load()
      show('Job restored')
      return true
    }
    await load()
    if (restoreProblemNow(err) === OFFLINE_RESTORE) markFetchFailed()
    show(restoreProblemNow(err))
    return false
  } finally {
    busy.value = ''
    restoreAbort = null
  }
}

async function settleInvoiceRestore(r: InvoiceRow) {
  return withRestoreTimeout(async (signal) => {
    const jobId = r.data.jobId
    if (jobId) {
      const jobDeleted = await rowDeleted('jobs', jobId, signal)
      if (jobDeleted) {
        const { data: job, error: jobRead } = await signed(supabase.from('jobs').select('id, deleted, data, updated_at').eq('org_id', me.orgId).eq('id', jobId), signal).maybeSingle()
        if (jobRead) throw jobRead
        const row = job as { deleted?: boolean, data?: Job, updated_at?: string } | null
        if (row?.deleted) await restoreJobRecord({ id: jobId, data: row.data ?? (r.data as unknown as Job), updated_at: row.updated_at || r.updated_at }, signal)
      }
    }
    if (!restoreLanded(await rowDeleted('invoices', r.id, signal))) {
      const { error: e } = await signed(supabase.from('invoices').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id), signal)
      if (e) throw e
    }
    if (jobId && restoreLanded(await rowDeleted('jobs', jobId, signal))) {
      await relinkJobInvoice(jobId, r.id, r.data.status, signal)
    }
    const invoiceBack = restoreLanded(await rowDeleted('invoices', r.id, signal))
    const jobDeleted = jobId ? await rowDeleted('jobs', jobId, signal) : false
    const jobBack = !jobId || jobDeleted == null || restoreLanded(jobDeleted)
    return invoiceBack && jobBack
  }, 8000, deviceOffline)
}

async function restoreInvoice(r: InvoiceRow) {
  if (!(await guardRestore())) return
  busy.value = r.id
  const ac = beginRestore()
  let linkNote = ''
  try {
    const already = await withRestoreTimeout((signal) => rowDeleted('invoices', r.id, signal).then(restoreLanded), 8000, deviceOffline, RESTORE_TIMEOUT, ac.signal)
    if (already && await settleInvoiceRestore(r)) {
      await load()
      show(`${invoiceLabel(r.number)} restored`)
      return
    }
    await withRestoreTimeout(async (signal) => {
      const jobId = r.data.jobId
      if (jobId) {
        const { data: job, error: jobRead } = await signed(supabase.from('jobs').select('id, deleted, data, updated_at').eq('org_id', me.orgId).eq('id', jobId), signal).maybeSingle()
        if (jobRead) throw jobRead
        const row = job as { deleted?: boolean, data?: Job, updated_at?: string } | null
        if (row?.deleted) {
          await restoreJobRecord({ id: jobId, data: row.data ?? (r.data as unknown as Job), updated_at: row.updated_at || r.updated_at }, signal)
          jobRows.value = jobRows.value.filter((x) => x.id !== jobId)
        }
      }
      const { error: e } = await signed(supabase.from('invoices').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id), signal)
      if (e) throw e
      if (jobId) {
        const linked = await relinkJobInvoice(jobId, r.id, r.data.status, signal)
        if (linked === 'conflict') linkNote = invoiceRelinkConflictMessage(invoiceLabel(r.number))
      }
    }, 8000, deviceOffline, RESTORE_TIMEOUT, ac.signal)
    if (!(await settleInvoiceRestore(r))) throw new Error('Could not restore that item. Try again.')
    await sync.run()
    await load()
    show(linkNote || `${invoiceLabel(r.number)} restored`)
  } catch (err) {
    if (await settleInvoiceRestore(r).catch(() => false)) {
      await sync.run().catch(() => {})
      await load()
      show(linkNote || `${invoiceLabel(r.number)} restored`)
      return
    }
    await load()
    if (restoreProblemNow(err) === OFFLINE_RESTORE) markFetchFailed()
    show(restoreProblemNow(err))
  } finally {
    busy.value = ''
    restoreAbort = null
  }
}

function onOffline() {
  reachSeq++
  void sync.noteOffline()
  online.value = false
  loadAbort?.abort()
  restoreAbort?.abort()
  loading.value = false
  busy.value = ''
}

function onOnline() {
  void sync.noteOnline()
  void refreshReachability()
}

onMounted(() => {
  addEventListener('online', onOnline)
  addEventListener('offline', onOffline)
  void refreshReachability()
  onlineTimer = setInterval(() => { void refreshReachability() }, 3000)
  watch(() => sync.status.state, () => { void refreshReachability() })
  void load()
})
onBeforeUnmount(() => {
  removeEventListener('online', onOnline)
  removeEventListener('offline', onOffline)
  if (onlineTimer) clearInterval(onlineTimer)
  reachSeq++
  loadAbort?.abort()
  restoreAbort?.abort()
})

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
      <p v-if="!online" class="muted" data-testid="deleted-offline">{{ OFFLINE_RESTORE }}</p>
      <p v-if="error" class="muted">{{ error }}</p>
      <div v-else-if="loading" class="muted" style="padding:20px 4px">Loading…</div>
      <div v-else-if="empty && loadedOnce" class="card empty"><h2>Nothing here</h2><p class="muted" style="margin:0">No quotes, customers, jobs, or invoices deleted in the last 30 days.</p></div>
      <p v-else-if="empty && !online" class="muted">Reconnect to load Recently deleted.</p>
      <div v-else class="list">
        <div v-for="r in customerRows" :key="`c-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.name || 'No name' }}</strong>
            <div class="sub">Customer · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="restoreDisabled || busy === r.id" @click="restoreCustomer(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
        <div v-for="r in jobRows" :key="`j-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ jobLabel(r.data) }}</strong>
            <div class="sub">Job · {{ r.data.scheduledDate ? dayLabel(r.data.scheduledDate) : 'Not scheduled' }} · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="restoreDisabled || busy === r.id" @click="restoreJob(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
        <div v-for="r in invoiceRows" :key="`i-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.customer?.name || 'No name' }}</strong>
            <div class="sub">{{ invoiceLabel(r.number) }} · Invoice · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="restoreDisabled || busy === r.id" @click="restoreInvoice(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
        <div v-for="r in quoteRows" :key="`q-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.customer?.name || 'No name' }}</strong>
            <div class="sub">#{{ r.number }} · {{ r.data.title }} · {{ range(r.data) }} · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="restoreDisabled || busy === r.id" @click="restoreQuote(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>
