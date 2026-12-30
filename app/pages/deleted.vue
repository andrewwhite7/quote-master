<script setup lang="ts">
// Quotes, customers, and jobs deleted in the last 30 days, from the database.
// Restoring one brings it back on every device at the next sync.
import type { Job, Quote, SavedCustomer } from '~/utils/types'
import { money, optionTotal } from '~/utils/helpers'
import { dayLabel, invoiceDeletedWithJob } from '~/utils/jobs'

const supabase = useSupabaseClient()
const { session } = useSession()
const { sync } = useStore()
const { show } = useAppToast()
const me = session.member!

interface QuoteRow { id: string, number: number, data: Quote, updated_at: string }
interface CustomerRow { id: string, data: SavedCustomer, updated_at: string }
interface JobRow { id: string, data: Job, updated_at: string }
const quoteRows = ref<QuoteRow[]>([])
const customerRows = ref<CustomerRow[]>([])
const jobRows = ref<JobRow[]>([])
const loading = ref(true)
const error = ref('')
const busy = ref('')

async function load() {
  loading.value = true
  error.value = ''
  // A record deleted a moment ago may not have uploaded yet: send it first.
  if (navigator.onLine) await sync.run().catch(() => {})
  const since = new Date(Date.now() - 30 * 864e5).toISOString()
  const [quotes, customers, jobs] = await Promise.all([
    supabase.from('quotes').select('id, number, data, updated_at')
      .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }),
    supabase.from('customers').select('id, data, updated_at')
      .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }),
    supabase.from('jobs').select('id, data, updated_at')
      .eq('org_id', me.orgId).eq('deleted', true).gte('updated_at', since).order('updated_at', { ascending: false }),
  ])
  loading.value = false
  const fail = quotes.error || customers.error || jobs.error
  if (fail) { error.value = navigator.onLine ? fail.message : 'Connect to the internet to see deleted items.'; return }
  quoteRows.value = (quotes.data ?? []) as QuoteRow[]
  customerRows.value = (customers.data ?? []) as CustomerRow[]
  jobRows.value = (jobs.data ?? []) as JobRow[]
}
onMounted(load)

async function restoreQuote(r: QuoteRow) {
  busy.value = r.id
  const { error: e } = await supabase.from('quotes').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id)
  busy.value = ''
  if (e) { show(navigator.onLine ? e.message : "You're offline. Try again with signal."); return }
  quoteRows.value = quoteRows.value.filter((x) => x.id !== r.id)
  await sync.run()
  show(`Quote #${r.number} restored`)
}

async function restoreCustomer(r: CustomerRow) {
  busy.value = r.id
  const { error: e } = await supabase.from('customers').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id)
  if (e) {
    busy.value = ''
    show(navigator.onLine ? e.message : "You're offline. Try again with signal.")
    return
  }
  // Equipment was soft-deleted with the customer. Bring those doors and openers back too.
  const { data: gear } = await supabase.from('equipment').select('id, data').eq('org_id', me.orgId).eq('deleted', true)
  const ids = ((gear ?? []) as Array<{ id: string, data?: { customerId?: string } }>)
    .filter((row) => row.data?.customerId === r.id)
    .map((row) => row.id)
  if (ids.length) {
    await supabase.from('equipment').update({ deleted: false } as never).eq('org_id', me.orgId).in('id', ids)
  }
  busy.value = ''
  customerRows.value = customerRows.value.filter((x) => x.id !== r.id)
  await sync.run()
  show(`${r.data.name || 'Customer'} restored`)
}

async function restoreJob(r: JobRow) {
  busy.value = r.id
  const { error: e } = await supabase.from('jobs').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', r.id)
  if (e) {
    busy.value = ''
    show(navigator.onLine ? e.message : "You're offline. Try again with signal.")
    return
  }
  // Deleting a job also deletes its invoice. Bring that invoice back only when
  // it was deleted with the job. An invoice deleted on its own stays deleted.
  const invoiceId = r.data.invoiceId
  if (invoiceId) {
    const { data: inv, error: invRead } = await supabase.from('invoices').select('id, deleted, updated_at')
      .eq('org_id', me.orgId).eq('id', invoiceId).maybeSingle()
    if (invRead) {
      busy.value = ''
      jobRows.value = jobRows.value.filter((x) => x.id !== r.id)
      await sync.run()
      show(navigator.onLine ? invRead.message : "You're offline. Try again with signal.")
      return
    }
    const invoice = inv as { deleted?: boolean, updated_at?: string } | null
    if (invoice?.deleted && invoiceDeletedWithJob(r.updated_at, invoice.updated_at || '')) {
      const { error: invErr } = await supabase.from('invoices').update({ deleted: false } as never).eq('org_id', me.orgId).eq('id', invoiceId)
      if (invErr) {
        busy.value = ''
        jobRows.value = jobRows.value.filter((x) => x.id !== r.id)
        await sync.run()
        show(navigator.onLine ? invErr.message : "You're offline. Try again with signal.")
        return
      }
    }
  }
  busy.value = ''
  jobRows.value = jobRows.value.filter((x) => x.id !== r.id)
  await sync.run()
  show('Job restored')
}

const range = (q: Quote) => {
  const t = (q.options ?? []).map(optionTotal)
  if (!t.length) return ''
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`
}
const daysLeft = (at: string) => Math.max(0, 30 - Math.floor((Date.now() - Date.parse(at)) / 864e5))
const empty = computed(() => !quoteRows.value.length && !customerRows.value.length && !jobRows.value.length)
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
      <p class="muted" style="margin:4px 4px 14px;font-size:14px">Deleted quotes, customers, and jobs stay here for 30 days. Older ones are kept in your records but no longer listed.</p>
      <p v-if="error" class="muted">{{ error }}</p>
      <div v-else-if="loading" class="muted" style="padding:20px 4px">Loading…</div>
      <div v-else-if="empty" class="card empty"><h2>Nothing here</h2><p class="muted" style="margin:0">No quotes, customers, or jobs deleted in the last 30 days.</p></div>
      <div v-else class="list">
        <div v-for="r in customerRows" :key="`c-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.name || 'No name' }}</strong>
            <div class="sub">Customer · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="busy === r.id" @click="restoreCustomer(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
        <div v-for="r in jobRows" :key="`j-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ jobLabel(r.data) }}</strong>
            <div class="sub">Job · {{ r.data.scheduledDate ? dayLabel(r.data.scheduledDate) : 'Not scheduled' }} · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="busy === r.id" @click="restoreJob(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
        <div v-for="r in quoteRows" :key="`q-${r.id}`" class="list-row">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ r.data.customer?.name || 'No name' }}</strong>
            <div class="sub">#{{ r.number }} · {{ r.data.title }} · {{ range(r.data) }} · {{ daysLeft(r.updated_at) }} days left</div>
          </span>
          <button class="btn sm" :disabled="busy === r.id" @click="restoreQuote(r)">{{ busy === r.id ? 'Restoring…' : 'Restore' }}</button>
        </div>
      </div>
    </div>
  </div>
</template>
