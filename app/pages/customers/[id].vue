<script setup lang="ts">
import { navigateUrl } from '~/utils/myDay'
import { callUrl, textUrl } from '~/utils/phone'
import { money, optionTotal, quoteDate } from '~/utils/helpers'
import { CUSTOMER_NAME_HINT_AT, CUSTOMER_NAME_MAX } from '~/utils/names'
import { dayLabel, invoiceLabel, jobStatusLabel, jobTotal } from '~/utils/jobs'
import { balanceOf, paymentsOf } from '~/utils/payments'
import { customerSaveProblem, duplicateNamePhone, quotesForCustomer } from '~/utils/customers'
import { warrantyListedForCustomer } from '~/utils/jobCustomer'
import { hasOpenClaim } from '~/utils/warranty'
import type { Quote } from '~/utils/types'
import { SAVED_UPLOADING, saveMark, saveNotice, settledWithin } from '~/utils/sync'

definePageMeta({ layout: 'default', compactTabs: false })

const route = useRoute()
const router = useRouter()
const { state, sync, newQuote, deleteCustomer, deletedCustomer, equipmentFor, isUnsavedCustomer, commitCustomerDraft, discardCustomerDraft } = useStore()
const { can, session } = useSession()
const { templatesForTrade } = useTrade()
const shownTemplates = computed(() => templatesForTrade(state.templates))
const api = useApi()
const { show } = useAppToast()
const c = computed(() => state.customers.find((x) => x.id === route.params.id))
const gone = computed(() => {
  const id = String(route.params.id || '')
  if (!id || c.value) return null
  const local = deletedCustomer(id)
  if (local) return local
  const linked = state.jobs.some((j) => j.customerId === id)
    || state.quotes.some((q) => q.customerId === id)
    || state.warranties.some((r) => r.customerId === id)
    || state.invoices.some((i) => i.customerId === id)
  return linked ? { id, name: '', phone: '', email: '', address: '', notes: '', createdAt: '' } : null
})
const saveProblem = ref('')
const duplicateWarn = ref('')
const confirmDuplicate = ref(false)
const namePasteWarn = ref('')
const isDraft = computed(() => !!c.value && isUnsavedCustomer(c.value.id))
const quotes = computed(() => c.value ? quotesForCustomer(state.quotes, c.value.id) : [])
const equipment = computed(() => c.value ? equipmentFor(c.value.id) : [])
const jobs = computed(() => c.value ? state.jobs.filter((j) => j.customerId === c.value!.id).sort((a, b) => (b.scheduledDate || b.createdAt).localeCompare(a.scheduledDate || a.createdAt)) : [])
const warranties = computed(() => c.value ? state.warranties.filter((r) => warrantyListedForCustomer(r, c.value!.id, jobs.value.map((j) => j.id))).sort((a, b) => b.startDate.localeCompare(a.startDate)) : [])
const invoices = computed(() => c.value ? state.invoices.filter((i) => i.customerId === c.value!.id || jobs.value.some((j) => j.id === i.jobId)).sort((a, b) => b.number - a.number) : [])
const paid = computed(() => invoices.value.reduce((s, i) => s + paymentsOf(i).reduce((t, p) => t + (Number(p.amount) || 0), 0), 0))
const choosing = ref(false)
watch([c, () => route.query.new], ([cust, isNew]) => {
  if (!cust || isNew !== '1') return
  choosing.value = true
  const next = { ...route.query }
  delete next.new
  router.replace({ query: next })
}, { immediate: true })

// Edits here also update draft quotes for this customer, so the next send
// uses the right phone/email. Sent and approved quotes keep what was on them.
watch(() => c.value && [c.value.name, c.value.phone, c.value.email, c.value.address].join('\u0000'), () => {
  if (!c.value) return
  saveProblem.value = ''
  duplicateWarn.value = ''
  confirmDuplicate.value = false
  for (const q of quotes.value) {
    if (q.status !== 'draft') continue
    for (const f of ['name', 'phone', 'email', 'address'] as const) if (q.customer[f] !== c.value[f]) q.customer[f] = c.value[f]
  }
})

// A new customer stays a draft until Save. Leaving discards it, even if an
// address suggestion filled the address. Saved customers keep the old blank
// cleanup for a record that was already stored empty.
onBeforeRouteLeave(() => {
  const x = c.value
  if (!x) return
  if (isUnsavedCustomer(x.id)) {
    discardCustomerDraft(x.id)
    return
  }
  if (![x.name, x.phone, x.email, x.address, x.notes].some((v) => v.trim()) && !quotes.value.length && !jobs.value.length) deleteCustomer(x.id)
})

const tel = computed(() => c.value ? callUrl(c.value.phone) : '')
const mapUrl = computed(() => navigateUrl(c.value?.address || ''))

const picked = ref<string | null | undefined>(undefined)
function startQuote() {
  if (picked.value === undefined) return
  const q = newQuote(picked.value ?? undefined, c.value!.id)
  choosing.value = false
  picked.value = undefined
  router.push(`/q/${q.id}`)
}
watch(choosing, (open) => { if (!open) picked.value = undefined })
const confirmingDelete = ref(false)
function remove() {
  if (!can.manage) return
  confirmingDelete.value = true
}
function doRemove() {
  confirmingDelete.value = false
  const name = c.value!.name || 'Customer'
  const undo = deleteCustomer(c.value!.id)
  router.replace('/customers')
  show(`${name} deleted; their quotes and work history are kept`, { label: 'Undo', run: undo })
}
const range = (q: Quote) => {
  if (q.approval) return money(q.approval.total)
  const t = q.options.map(optionTotal)
  if (!t.length) return '-'
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`
}
const saveState = ref<'idle' | 'saving' | 'saved'>('idle')
let savedT: ReturnType<typeof setTimeout> | undefined
function cancelDraft() {
  router.replace('/customers')
}
function onNamePaste(event: ClipboardEvent) {
  const pasted = event.clipboardData?.getData('text') ?? ''
  const current = c.value?.name ?? ''
  if ((current + pasted).length > CUSTOMER_NAME_MAX) namePasteWarn.value = `Names stop at ${CUSTOMER_NAME_MAX} characters.`
  else namePasteWarn.value = ''
}
async function saveNow() {
  if (saveState.value === 'saving' || !c.value) return
  saveProblem.value = customerSaveProblem(c.value) || ''
  if (saveProblem.value) return
  const dup = duplicateNamePhone(state.customers, c.value, c.value.id)
  if (dup && !confirmDuplicate.value) {
    duplicateWarn.value = `A customer named ${dup.name} with this phone is already saved.`
    confirmDuplicate.value = true
    return
  }
  duplicateWarn.value = ''
  confirmDuplicate.value = false
  saveMark('tap')
  saveState.value = 'saving'
  if (c.value && isUnsavedCustomer(c.value.id)) commitCustomerDraft(c.value.id)
  sync.persist()
  saveMark('persisted')
  const done = sync.run()
  const offline = sync.knownOffline()
  const waited = offline ? false : await settledWithin(done)
  saveMark(waited ? 'run:back' : 'run:ui')
  saveState.value = 'saved'
  show(offline ? saveNotice('offline') : waited ? saveNotice(sync.status.state) : SAVED_UPLOADING)
  saveMark('toast')
  clearTimeout(savedT)
  savedT = setTimeout(() => { saveState.value = 'idle' }, 1600)
}
onBeforeUnmount(() => clearTimeout(savedT))
const won = computed(() => quotes.value.filter((q) => q.status === 'approved').reduce((s, q) => s + (q.approval?.total ?? 0), 0))

const portalBusy = ref(false)
const portalUrl = ref('')
const portalNote = ref('')
const portalState = ref<'loading' | 'none' | 'active' | 'off'>('loading')
async function loadPortalState() {
  const customer = c.value
  if (!customer || !session.member) return
  try {
    const r = await api<{ state: 'none' | 'active' | 'off' }>(`/api/customers/portal?orgId=${encodeURIComponent(session.member.orgId)}&customerId=${encodeURIComponent(customer.id)}`, 'GET')
    portalState.value = r.state
  } catch {
    portalState.value = 'none'
  }
}
watch(() => `${session.member?.orgId ?? ''}:${c.value?.id ?? ''}`, () => {
  portalUrl.value = ''
  portalNote.value = ''
  portalState.value = 'loading'
  void loadPortalState()
}, { immediate: true })
function portalWhen(iso?: string) {
  const t = iso ? new Date(iso).getTime() : NaN
  return Number.isFinite(t) ? new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : ''
}
function selectPortal(event: FocusEvent) {
  const el = event.target
  if (el instanceof HTMLInputElement) el.select()
}
async function copyPortalUrl(url: string) {
  portalUrl.value = url
  try {
    await navigator.clipboard.writeText(url)
    return true
  } catch {
    return false
  }
}
async function portal(action: 'link' | 'send' | 'revoke' | 'regenerate') {
  const customer = c.value
  if (!customer || !session.member || portalBusy.value) return
  if (action === 'revoke' && !confirm('Turn off this customer’s link? The link they already have will stop opening.')) return
  if (action === 'regenerate' && !confirm('Create a new link? The previous link will stop opening.')) return
  portalBusy.value = true
  portalNote.value = ''
  try {
    const done = sync.run()
    if (!sync.knownOffline()) await settledWithin(done)
    const r = await api<{ url?: string, expiresAt?: string, sent?: boolean, to?: string, revoked?: boolean }>('/api/customers/portal', 'POST', {
      orgId: session.member.orgId, customerId: customer.id, action,
    })
    if (action === 'revoke') {
      portalUrl.value = ''
      portalState.value = 'off'
      portalNote.value = 'Link turned off. The old link no longer opens.'
      return
    }
    portalState.value = 'active'
    const until = portalWhen(r.expiresAt)
    if (action === 'send' && r.sent && r.to) {
      portalUrl.value = r.url || ''
      portalNote.value = until ? `Emailed to ${r.to}. It works until ${until}.` : `Emailed to ${r.to}.`
      return
    }
    if (!r.url) return
    const copied = await copyPortalUrl(r.url)
    const fresh = action === 'regenerate'
      ? 'New link copied. The previous link no longer opens.'
      : action === 'send'
        ? 'No email went out. Link copied instead.'
        : 'Link copied.'
    portalNote.value = `${fresh}${until ? ` It works until ${until}.` : ''}${copied ? '' : ' Press and hold the link to copy it.'}`
  } catch (e) {
    show((e as Error).message)
  } finally {
    portalBusy.value = false
  }
}
</script>

<template>
  <div v-if="c">
    <header class="topbar" :class="{ unnamed: !c.name }">
      <div class="side"><UButton to="/customers" variant="ghost" size="lg" class="back-btn" aria-label="‹ Customers"><span>‹<span class="back-label"> Customers</span></span></UButton></div>
      <h1>{{ c.name || 'New customer' }}</h1>
      <div class="side end">
        <UButton v-if="isDraft" size="lg" variant="ghost" class="min-h-[44px] min-w-[44px] justify-center" @click="cancelDraft">Cancel</UButton>
        <UButton size="lg" class="min-h-[44px] min-w-[44px] justify-center" :loading="saveState === 'saving'" @click="saveNow">{{ saveState === 'saved' ? 'Saved' : confirmDuplicate ? 'Save anyway' : 'Save' }}</UButton>
      </div>
    </header>

    <div class="page">
      <div v-if="!isDraft && (c.phone || c.email || c.address)" class="actions">
        <a v-if="tel" :href="tel" class="act"><UIcon name="i-lucide-phone" class="size-5" />Call</a>
        <a v-if="tel" :href="textUrl(c.phone)" class="act"><UIcon name="i-lucide-message-square" class="size-5" />Text</a>
        <a v-if="c.email" :href="`mailto:${c.email}`" class="act"><UIcon name="i-lucide-mail" class="size-5" />Email</a>
        <a v-if="mapUrl" :href="mapUrl" target="_blank" rel="noopener" class="act"><UIcon name="i-lucide-map-pin" class="size-5" />Navigate</a>
      </div>

      <div v-if="!isDraft" class="section-title">Customer link</div>
      <div v-if="!isDraft" class="card pad portal-card">
        <p class="portal-lead">One link for this customer’s quotes, invoices, and warranties. It works for 90 days. Costs and team notes stay hidden.</p>
        <p v-if="portalState === 'off'" class="portal-note" role="status">This link is off. The old link no longer opens.</p>
        <p v-else-if="!can.manage && portalState === 'none'" class="portal-note">An owner or admin can create this link.</p>
        <div v-if="portalState === 'active'" class="portal-actions">
          <input v-if="portalUrl" class="input portal-url" readonly :value="portalUrl" aria-label="Customer link" @focus="selectPortal">
          <button type="button" class="btn primary" :disabled="portalBusy" @click="portal('link')">Copy link</button>
          <button v-if="c.email && c.email.trim()" type="button" class="btn" :disabled="portalBusy" @click="portal('send')">Email link</button>
        </div>
        <div v-if="can.manage && portalState === 'none'" class="portal-actions">
          <button type="button" class="btn primary" :disabled="portalBusy" @click="portal('link')">Create link</button>
        </div>
        <div v-if="can.manage && (portalState === 'active' || portalState === 'off')" class="portal-actions">
          <button type="button" class="btn" :disabled="portalBusy" @click="portal('regenerate')">New link</button>
          <button v-if="portalState === 'active'" type="button" class="btn danger" :disabled="portalBusy" @click="portal('revoke')">Turn off</button>
        </div>
        <p v-if="portalNote" class="portal-note" role="status">{{ portalNote }}</p>
      </div>

      <p v-if="saveProblem" class="warn-box" role="alert">{{ saveProblem }}</p>
      <p v-if="duplicateWarn" class="warn-box" role="status">{{ duplicateWarn }} Save again to keep both.</p>

      <div class="section-title">Details</div>
      <div class="card pad grid2">
        <label class="field"><span>Name</span><input v-model="c.name" class="input" autocapitalize="words" :maxlength="CUSTOMER_NAME_MAX" placeholder="Jane Smith" :autofocus="!c.name" @paste="onNamePaste"><small v-if="c.name.length >= CUSTOMER_NAME_HINT_AT" class="name-limit" role="status">{{ c.name.length }}/{{ CUSTOMER_NAME_MAX }} characters</small><small v-if="namePasteWarn" class="name-limit" role="status">{{ namePasteWarn }}</small></label>
        <label class="field"><span>Mobile</span><input v-model="c.phone" class="input" type="tel" inputmode="tel" placeholder="469-555-0100"></label>
        <label class="field"><span>Email</span><input v-model="c.email" class="input" type="email" inputmode="email" autocapitalize="off" placeholder="jane@email.com"></label>
        <label class="field"><span>Address</span><AddressInput v-model="c.address" /></label>
        <label class="field" style="grid-column:1/-1"><span>Notes (only your team sees these)</span><textarea v-model="c.notes" class="input" rows="3" placeholder="Gate code, dog in the yard, door size, springs installed…" /></label>
      </div>

      <div v-if="!isDraft" class="section-title">
        Equipment <span class="count">{{ equipment.length }}</span>
        <span class="spacer" />
        <UButton :to="`/equipment/new?customer=${c.id}`" size="md" variant="soft" icon="i-lucide-plus" class="add-link" aria-label="Add equipment">Add</UButton>
      </div>
      <div v-if="!isDraft" class="list">
        <NuxtLink v-for="e in equipment" :key="e.id" :to="`/equipment/${e.id}`" class="list-row">
          <span class="grow">
            <strong>{{ e.kind === 'door' ? 'Door' : 'Opener' }}<template v-if="e.brand || e.model"> · {{ [e.brand, e.model].filter(Boolean).join(' ') }}</template></strong>
            <div class="sub">{{ [e.size, e.springSpecs?.wireSize, e.installDate ? `Installed ${e.installDate}` : ''].filter(Boolean).join(' · ') || 'No details yet' }}</div>
          </span>
          <span class="chev">›</span>
        </NuxtLink>
        <div v-if="!equipment.length" class="list-row muted">No doors or openers on file yet</div>
      </div>

      <div v-if="!isDraft" class="section-title">
        Warranties <span class="count">{{ warranties.length }}</span>
        <span class="spacer" />
        <NuxtLink v-if="can.manage" :to="`/warranties/new?customer=${c.id}`" class="btn soft add-link" aria-label="Add warranty">+ Add</NuxtLink>
      </div>
      <div v-if="!isDraft" class="list">
        <NuxtLink v-for="r in warranties" :key="r.id" :to="`/warranties/${r.id}`" class="list-row">
          <span class="grow">
            <strong>{{ r.optionName || 'Warranty record' }}</strong>
            <span v-if="hasOpenClaim(r)" class="claim-flag">Claim open</span>
            <div class="sub">Installed {{ dayLabel(r.startDate) }}</div>
            <WarrantyChips :record="r" style="margin-top:6px" />
          </span>
          <span class="chev">›</span>
        </NuxtLink>
        <div v-if="!warranties.length" class="list-row muted">No warranty records yet — they appear when a job is completed</div>
      </div>

      <div v-if="!isDraft" class="section-title">Photos</div>
      <PhotoGrid v-if="!isDraft" :customer-id="c.id" />

      <div v-if="!isDraft" class="section-title">
        Quotes <span class="count">{{ quotes.length }}</span>
        <span class="spacer" />
        <span v-if="won && can.revenue" class="won-total tabular">{{ money(won) }} approved</span>
      </div>
      <div v-if="!isDraft" class="list">
        <NuxtLink v-for="q in quotes" :key="q.id" :to="`/q/${q.id}`" class="list-row">
          <span class="grow">
            <strong>#{{ q.number }} · {{ q.title }}</strong>
            <div class="sub">{{ quoteDate(q) }}</div>
          </span>
          <span style="text-align:right">
            <div v-if="can.revenue" class="tabular" style="font-weight:700;font-size:15px;white-space:nowrap">{{ range(q) }}</div>
            <span class="chip" :class="q.status" style="margin-top:4px">{{ q.status }}</span>
          </span>
        </NuxtLink>
        <button class="list-row" style="color:var(--blue);font-weight:700" :disabled="!c.name.trim()" @click="choosing = true">+ New quote for {{ c.name || 'this customer' }}</button>
      </div>

      <div v-if="!isDraft" class="section-title">
        Jobs <span class="count">{{ jobs.length }}</span>
      </div>
      <div v-if="!isDraft" class="list">
        <NuxtLink v-for="j in jobs" :key="j.id" :to="`/jobs/${j.id}`" class="list-row">
          <span class="grow">
            <strong>{{ dayLabel(j.scheduledDate) }}<template v-if="j.arrivalWindow"> · {{ j.arrivalWindow }}</template></strong>
            <div class="sub">{{ j.description || j.serviceAddress }}</div>
          </span>
          <span style="text-align:right">
            <div v-if="can.revenue" class="tabular" style="font-weight:700;font-size:15px;white-space:nowrap">{{ money(jobTotal(j)) }}</div>
            <span class="chip" :class="j.status" style="margin-top:4px;text-transform:none">{{ jobStatusLabel(j) }}</span>
          </span>
        </NuxtLink>
        <NuxtLink class="list-row" style="color:var(--blue);font-weight:700" :to="`/jobs/new?customer=${c.id}`">+ New job for {{ c.name || 'this customer' }}</NuxtLink>
      </div>
      <div v-if="!isDraft && can.revenue" class="section-title">
        Invoices <span class="count">{{ invoices.length }}</span>
        <span class="spacer" />
        <span v-if="paid" class="tabular" style="color:var(--green);text-transform:none;letter-spacing:0">{{ money(paid) }} paid</span>
      </div>
      <div v-if="!isDraft && can.revenue" class="list">
        <NuxtLink v-for="i in invoices" :key="i.id" :to="`/invoices/${i.id}`" class="list-row">
          <span class="grow"><strong>{{ invoiceLabel(i.number) }}</strong><div class="sub">{{ quoteDate(i) }}</div></span>
          <span style="text-align:right">
            <div class="tabular" style="font-weight:700;font-size:15px">{{ i.status === 'paid' ? money(i.total) : `${money(balanceOf(i))} due` }}</div>
            <span class="chip" :class="i.status" style="margin-top:4px;text-transform:none">{{ i.status === 'paid' ? 'Paid' : i.status === 'partial' ? 'Part paid' : 'Unpaid' }}</span>
          </span>
        </NuxtLink>
        <div v-if="!invoices.length" class="list-row muted">No invoices yet</div>
      </div>
      <button v-if="!isDraft && can.manage" class="btn danger block" style="margin-top:28px" @click="remove">Delete customer</button>
      <button v-if="isDraft" class="btn block" style="margin-top:28px;min-height:44px" @click="cancelDraft">Cancel</button>
    </div>

    <div v-if="confirmingDelete" class="sheet-backdrop" @click.self="confirmingDelete = false">
      <div class="sheet" role="alertdialog" aria-labelledby="delete-customer-h">
        <div class="grab" />
        <h2 id="delete-customer-h">Delete {{ c.name || 'this customer' }}?</h2>
        <p>Their saved customer and equipment records will be removed. Quotes, jobs, invoices, and their copied contact details stay in history. You can restore this customer from Recently deleted within 30 days.</p>
        <button class="btn danger block" style="min-height:54px" @click="doRemove">Delete customer</button>
        <button class="btn block" style="margin-top:8px" @click="confirmingDelete = false">Keep customer</button>
      </div>
    </div>
    <div v-if="choosing" class="sheet-backdrop" @click.self="choosing = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>New quote for {{ c.name }}</h2><button class="btn ghost sm" @click="choosing = false">Cancel</button></div>
        <div class="list">
          <button v-for="t in shownTemplates" :key="t.id" class="list-row" :class="{ picked: picked === t.id }" @click="picked = t.id">
            <span class="grow"><strong>{{ t.name }}</strong><div class="sub">{{ t.options.length }} options</div></span><span class="chev">›</span>
          </button>
          <button class="list-row" :class="{ picked: picked === null }" @click="picked = null"><span class="grow"><strong>Blank quote</strong></span><span class="chev">›</span></button>
        </div>
        <div class="row" style="margin-top:14px">
          <span class="spacer" />
          <button class="btn" @click="choosing = false">Cancel</button>
          <button class="btn primary" :disabled="picked === undefined" @click="startQuote">Create quote</button>
        </div>
      </div>
    </div>
  </div>
  <div v-else-if="gone" class="page empty">
    <h2>This customer was deleted</h2>
    <p class="muted" style="margin-top:8px">Jobs, invoices, and warranties still keep the copied name. Restore the customer from Recently deleted to open this page again.</p>
    <NuxtLink v-if="can.manage" to="/deleted" class="btn" style="margin-top:12px">Restore customer</NuxtLink>
    <NuxtLink to="/customers" class="btn" style="margin-top:12px">Back to customers</NuxtLink>
  </div>
  <div v-else class="page empty"><h2>Customer not found</h2><NuxtLink to="/customers" class="btn" style="margin-top:12px">Back to customers</NuxtLink></div>
</template>

<style scoped>
.actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(72px, 1fr)); gap: 8px; margin-top: 4px; }
.section-title { text-transform: none; letter-spacing: 0; font-size: 22px; font-weight: 600; color: var(--ink); }
.back-btn { padding-left: 4px; }
@media (max-width: 440px) {
  .topbar.unnamed .side:first-child { min-width: 44px; }
  .unnamed .back-btn { justify-content: center; padding: 0; font-size: 24px; }
  .unnamed .back-label { display: none; }
}
.topbar .side.end { display: flex; align-items: center; gap: 4px; }
/* Body size, not the 22px section-title size it sits inside (issue #83). */
.won-total { font-size: var(--text-body); font-weight: 600; line-height: 1.4; color: var(--green); }
.topbar h1 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; white-space: normal; overflow-wrap: anywhere; text-overflow: unset; line-height: 1.2; }
.add-link { min-height: 44px; }
.page { padding-bottom: calc(max(var(--tabbar-h, 0px), var(--safe-bottom) + var(--tabbar)) + var(--space-8) + var(--syncchip-h, 0px)); }
.act { display: grid; justify-items: center; gap: 4px; padding: 8px 6px; min-height: 64px; background: var(--color-surface); border: 1px solid var(--line); border-radius: var(--qm-radius-lg); font-size: var(--qm-text-sm); font-weight: 700; color: var(--blue); }
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.claim-flag { font-size: 12px; font-weight: 700; color: var(--gold-ink); background: var(--gold-soft); border-radius: var(--radius-full); padding: 2px 8px; margin-left: 6px; white-space: nowrap; }
.name-limit { display: block; margin: var(--space-1) 2px 0; color: var(--color-text-muted); font-size: var(--qm-text-xs); text-align: right; }
.list-row:disabled { opacity: .45; }
.portal-card { display: grid; gap: 12px; min-width: 0; }
.portal-lead, .portal-note { margin: 0; color: var(--ink-2); overflow-wrap: anywhere; }
.portal-actions { display: flex; flex-wrap: wrap; gap: 8px; min-width: 0; }
.portal-actions .btn { flex: 0 0 auto; white-space: normal; text-align: center; }
.portal-url { flex: 1 1 8rem; width: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.list-row.picked { background: var(--blue-soft); }
</style>
