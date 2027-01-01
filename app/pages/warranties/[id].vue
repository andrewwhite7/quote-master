<script setup lang="ts">
// One warranty record: what was installed, what's still covered, and the
// claims against it. Also the manual-create form (id "new") used for
// backfilling past work — e.g. Housecall-era jobs — with any start date
// and custom per-component terms.
import { navigateUrl } from '~/utils/myDay'
import { callUrl, textUrl } from '~/utils/phone'
import type { SavedCustomer, WarrantyClaim, WarrantyComponent, WarrantyRecord } from '~/utils/types'
import { WARRANTY_STATUS } from '~/utils/status'
import {
  componentStatus, componentToDraft, draftToComponent, hasOpenClaim, recordStatus, termLabel,
  warrantyJobNotice, warrantyJobSource,
  WARRANTY_CATEGORY_LABEL, type WarrantyComponentDraft,
} from '~/utils/warranty'
import { dayKey, dayLabel } from '~/utils/jobs'
import { pickDetails } from '~/utils/customers'
import { warrantyCustomer } from '~/utils/jobCustomer'
import { uid } from '~/utils/helpers'
import { warrantyDraftProblem } from '~/utils/warrantyEdit'

definePageMeta({ layout: 'default', compactTabs: false })
const route = useRoute()
const router = useRouter()
const { state, saveWarrantyRecord, addWarrantyClaim, voidWarranty, transferWarranty, blankJob, addJob } = useStore()
const { session, can } = useSession()
const { copy, garage } = useTrade()
const toast = useAppToast()

const isNew = route.params.id === 'new'
// Manual records set their own terms. Techs never get this form; the
// server rejects the write too (warranty_record_for_tech_insert).
if (isNew && !can.manage) await navigateTo('/warranties')
const record = computed(() => isNew ? undefined : state.warranties.find((r) => r.id === route.params.id))
const job = computed(() => record.value?.jobId ? state.jobs.find((j) => j.id === record.value!.jobId) : undefined)
const quote = computed(() => record.value?.quoteId ? state.quotes.find((q) => q.id === record.value!.quoteId) : undefined)
const invoice = computed(() => record.value?.invoiceId ? state.invoices.find((i) => i.id === record.value!.invoiceId) : undefined)
// A tech cannot see every job. Missing from this device is not proof the
// job was deleted, so only a deleted row (local or server) counts for them.
const jobDeleted = ref(false)
watch(() => [record.value?.jobId, job.value?.id, can.manage, session.member?.orgId] as const, async ([jobId, presentId, manage, orgId]) => {
  jobDeleted.value = false
  if (!jobId || presentId || manage || !orgId) return
  if (typeof navigator !== 'undefined' && !navigator.onLine) return
  try {
    const { data } = await useSupabaseClient().from('jobs').select('id, deleted').eq('org_id', orgId).eq('id', jobId).maybeSingle()
    if (record.value?.jobId === jobId && data && (data as { deleted?: boolean }).deleted) jobDeleted.value = true
  } catch {
    // Offline or not visible: leave the deleted notice off.
  }
}, { immediate: true })
const jobSource = computed(() => warrantyJobSource({
  jobId: record.value?.jobId,
  jobPresent: !!job.value,
  jobDeleted: jobDeleted.value,
  seesAllJobs: can.manage,
}))
const jobNotice = computed(() => record.value ? warrantyJobNotice(jobSource.value, !!record.value.voidedAt, can.manage) : '')
const shownCustomer = computed(() => record.value ? warrantyCustomer(record.value, job.value) : { name: '', phone: '', email: '', address: '' })
const tel = computed(() => callUrl(shownCustomer.value.phone))
const mapUrl = computed(() => navigateUrl(record.value?.serviceAddress || ''))
const sourceLabel = (r: WarrantyRecord) => r.source === 'job' ? 'From a completed job' : r.source === 'housecall' ? 'Backfilled · Housecall era' : 'Added by hand'
const compTerm = (c: WarrantyComponent) =>
  c.coverage === 'none' ? 'No warranty'
  : c.coverage === 'manufacturer' ? 'Manufacturer warranty'
  : c.lifetime ? 'Lifetime'
  : `${termLabel(c.termMonths)}${c.expiresAt ? ` · to ${dayLabel(c.expiresAt)}` : ''}`

// ------------------------------------------------------------- claims
const claiming = ref(false)
const claimNote = ref('')
const claimKeys = ref<string[]>([])
function openClaim() {
  claimNote.value = ''
  claimKeys.value = []
  claiming.value = true
}
function logClaim() {
  const r = record.value
  if (!r || !claimNote.value.trim()) return
  addWarrantyClaim(r, {
    id: uid(), at: new Date().toISOString(),
    byUserId: session.member?.userId ?? '', byName: session.member?.displayName || session.member?.email || 'Team',
    note: claimNote.value.trim(), componentKeys: [...claimKeys.value],
  })
  claiming.value = false
  toast.show('Claim logged')
}
function bookVisit(claim: WarrantyClaim) {
  const r = record.value
  if (!r) return
  const j = blankJob()
  j.customer = { ...r.customer }
  j.customerId = r.customerId
  j.serviceAddress = r.serviceAddress
  j.equipmentId = r.equipmentId
  j.description = `Warranty claim: ${claim.note}`
  const added = addJob(j)
  claim.visitJobId = added.id
  saveWarrantyRecord(r)
  router.push(`/jobs/${added.id}`)
}
const resolving = ref<WarrantyClaim | null>(null)
const resolutionText = ref('')
/** Preset claim outcomes: tap one instead of typing (it stays editable). */
const OUTCOME_CHIPS = [
  'Covered — repaired at no charge',
  'Covered — part replaced under warranty',
  'Not covered — normal wear and tear',
  'Not covered — unrelated damage',
  'Customer declined the repair',
]
function openResolve(claim: WarrantyClaim) {
  resolving.value = claim
  resolutionText.value = claim.resolution ?? ''
}
function saveResolution() {
  const claim = resolving.value
  if (!can.manage || !claim || !record.value) return
  claim.resolution = resolutionText.value.trim()
  claim.resolvedAt = new Date().toISOString()
  saveWarrantyRecord(record.value)
  resolving.value = null
  toast.show('Outcome saved')
}
const claimComponentLabels = (claim: WarrantyClaim) => claim.componentKeys
  .map((k) => record.value?.components.find((c) => c.key === k)?.label)
  .filter(Boolean).join(', ')

// ------------------------------------------------------------- office: edit / void / transfer
const editing = ref(false)
const editStart = ref('')
const editOptionName = ref('')
const editNotes = ref('')
const editDrafts = ref<WarrantyComponentDraft[]>([])
const editProblem = ref('')
const editSaving = ref(false)
function openEdit() {
  const r = record.value
  if (!r) return
  editStart.value = r.startDate
  editOptionName.value = r.optionName ?? ''
  editNotes.value = r.notes ?? ''
  editDrafts.value = r.components.map(componentToDraft)
  editProblem.value = ''
  editing.value = true
}
function saveEdit() {
  const r = record.value
  if (!r || editSaving.value) return
  const problem = warrantyDraftProblem(editDrafts.value, editStart.value)
  if (problem) { editProblem.value = problem; return }
  editSaving.value = true
  const byKey = new Map(r.components.map((c) => [c.key, c]))
  r.startDate = editStart.value
  r.optionName = editOptionName.value.trim() || undefined
  r.notes = editNotes.value.trim() || undefined
  r.components = editDrafts.value.map((d) => draftToComponent(d, editStart.value, byKey.get(d.key)))
  r.edited = true
  try {
    saveWarrantyRecord(r)
  } catch (e) {
    editSaving.value = false
    editProblem.value = (e as Error).message
    return
  }
  editing.value = false
  editSaving.value = false
  toast.show('Warranty updated')
}
const voiding = ref(false)
const voidReason = ref('')
function doVoid() {
  const r = record.value
  if (!r || !voidReason.value.trim()) return
  voidWarranty(r, voidReason.value.trim())
  voiding.value = false
  toast.show('Warranty voided')
}
const pickingTransfer = ref(false)
function onTransferPick(c: SavedCustomer) {
  pickingTransfer.value = false
  if (!record.value) return
  transferWarranty(record.value, c)
  toast.show(`Transferred to ${c.name || 'the new homeowner'}`)
}
function onPickerNew() {
  pickingTransfer.value = false
  pickingCustomer.value = false
  toast.show('Add them under Customers first, then come back here.')
}

// ------------------------------------------------------------- create (manual / backfill)
const pickedCustomer = ref<SavedCustomer | null>(null)
const pickingCustomer = ref(false)
const cSource = ref<'manual' | 'housecall'>('manual')
const cStart = ref(dayKey())
const cAddress = ref('')
const cEquipmentId = ref('')
const cOptionName = ref('')
const cNotes = ref('')
const cDrafts = ref<WarrantyComponentDraft[]>([
  { key: uid(), category: 'springs', label: 'Springs', mode: 'months', months: 24, superseded: false },
])
const createProblem = ref('')
const customerEquipment = computed(() => pickedCustomer.value ? state.equipment.filter((e) => e.customerId === pickedCustomer.value!.id) : [])
function onCustomerPick(c: SavedCustomer) {
  pickingCustomer.value = false
  pickedCustomer.value = c
  if (!cAddress.value) cAddress.value = c.address
}
function createRecord() {
  if (!can.manage) return
  const cust = pickedCustomer.value
  if (!cust) { toast.show('Pick the customer first'); return }
  const problem = warrantyDraftProblem(cDrafts.value, cStart.value)
  if (problem) { createProblem.value = problem; toast.show(problem); return }
  createProblem.value = ''
  const components = cDrafts.value.map((d) => draftToComponent(d, cStart.value))
  const now = new Date().toISOString()
  const rec: WarrantyRecord = {
    id: uid(),
    source: cSource.value,
    customerId: cust.id,
    customer: pickDetails(cust),
    serviceAddress: cAddress.value.trim() || cust.address,
    ...(cEquipmentId.value ? { equipmentId: cEquipmentId.value } : {}),
    ...(cOptionName.value.trim() ? { optionName: cOptionName.value.trim() } : {}),
    startDate: cStart.value,
    components,
    claims: [],
    ...(cNotes.value.trim() ? { notes: cNotes.value.trim() } : {}),
    createdAt: now,
    updatedAt: now,
  }
  saveWarrantyRecord(rec)
  router.replace(`/warranties/${rec.id}`)
}
if (isNew) {
  const q = String(route.query.customer || '')
  if (q) {
    const c = state.customers.find((x) => x.id === q)
    if (c) onCustomerPick(c)
  }
  if (route.query.source === 'housecall') cSource.value = 'housecall'
}
</script>

<template>
  <!-- ================= create ================= -->
  <div v-if="isNew && can.manage">
    <header class="topbar">
      <div class="side"><UButton to="/warranties" variant="ghost" size="lg" icon="i-lucide-chevron-left" class="back-btn">Warranties</UButton></div>
      <h1>Add warranty</h1>
      <div class="side end" />
    </header>
    <div class="page">
      <div class="section-title">Customer</div>
      <div class="list">
        <button class="list-row" @click="pickingCustomer = true">
          <span class="grow">
            <strong>{{ pickedCustomer ? pickedCustomer.name || 'No name' : 'Choose customer' }}</strong>
            <div class="sub">{{ pickedCustomer ? [pickedCustomer.address, pickedCustomer.phone].filter(Boolean).join(' · ') : 'Who the work was done for' }}</div>
          </span>
          <UIcon name="i-lucide-chevron-right" class="chev" />
        </button>
      </div>

      <div class="section-title">The work</div>
      <div class="card pad grid2">
        <label class="field"><span>Record type</span>
          <select v-model="cSource" class="input">
            <option value="manual">Added by hand</option>
            <option value="housecall">Backfill · Housecall era</option>
          </select>
        </label>
        <div class="field"><label for="w-create-start">Installed / coverage starts</label><DateField id="w-create-start" v-model="cStart" /></div>
        <label class="field"><span>Service address</span><input v-model="cAddress" class="input" :placeholder="garage ? 'Where the door is' : 'Where the work is'"></label>
        <label v-if="customerEquipment.length" class="field"><span>Equipment</span>
          <select v-model="cEquipmentId" class="input">
            <option value="">Not linked</option>
            <option v-for="e in customerEquipment" :key="e.id" :value="e.id">{{ e.kind === 'door' ? 'Door' : 'Opener' }} · {{ [e.brand, e.model, e.size].filter(Boolean).join(' ') || 'Unnamed' }}</option>
          </select>
        </label>
        <label class="field"><span>Package / option name (optional)</span><input v-model="cOptionName" class="input" :placeholder="garage ? 'e.g. Premium Spring Renewal' : 'e.g. Premium service package'"></label>
        <label class="field" style="grid-column:1/-1"><span>Notes (optional)</span><textarea v-model="cNotes" class="input" rows="2" /></label>
      </div>

      <div class="section-title">Parts covered</div>
      <WarrantyEditor v-model="cDrafts" :start-date="cStart" />

      <p v-if="createProblem" class="warn-box" role="alert">{{ createProblem }}</p>
      <UButton block size="xl" class="create-record" @click="createRecord">Create record</UButton>
    </div>
    <CustomerPicker v-if="pickingCustomer" @pick="onCustomerPick" @new="onPickerNew" @close="pickingCustomer = false" />
  </div>

  <!-- ================= detail ================= -->
  <div v-else-if="record">
    <header class="topbar">
      <div class="side"><UButton to="/warranties" variant="ghost" size="lg" icon="i-lucide-chevron-left" class="back-btn">Warranties</UButton></div>
      <h1>{{ shownCustomer.name || 'Warranty' }}</h1>
      <div class="side end">
        <button v-if="can.manage && !record.voidedAt" class="btn ghost sm" @click="openEdit">Edit</button>
      </div>
    </header>
    <div class="page">
      <div v-if="record.voidedAt" class="warn-box" role="alert" style="margin-top:4px">
        <UIcon name="i-lucide-circle-slash" class="size-5 shrink-0" />
        <span>This warranty was voided<template v-if="record.voidReason">: {{ record.voidReason }}</template></span>
      </div>

      <div class="card info">
        <div class="row" style="flex-wrap:wrap;gap:8px">
          <StatusBadge :status="WARRANTY_STATUS[recordStatus(record)]" />
          <span v-if="record.edited" class="muted" style="font-size:13px">Terms edited by hand</span>
          <span class="spacer" />
          <span class="muted">Installed {{ dayLabel(record.startDate) }}</span>
        </div>
        <div v-if="record.optionName" style="font-weight:700;margin-top:8px">{{ record.optionName }}</div>
        <div class="muted" style="font-size:14px">{{ sourceLabel(record) }}</div>
        <div v-if="record.serviceAddress" class="addr">{{ record.serviceAddress }}</div>
        <p v-if="record.notes" class="warranty-notes">{{ record.notes }}</p>
        <div class="actions">
          <a v-if="tel" :href="tel" class="act"><UIcon name="i-lucide-phone" class="size-5" />Call</a>
          <a v-if="tel" :href="textUrl(shownCustomer.phone)" class="act"><UIcon name="i-lucide-message-square" class="size-5" />Text</a>
          <a v-if="mapUrl" :href="mapUrl" target="_blank" rel="noopener" class="act"><UIcon name="i-lucide-map-pin" class="size-5" />Navigate</a>
          <NuxtLink v-if="record.customerId || job?.customerId" :to="`/customers/${record.customerId || job!.customerId}`" class="act"><UIcon name="i-lucide-user" class="size-5" />Customer</NuxtLink>
        </div>
      </div>

      <p v-if="jobNotice" class="warn-box" data-testid="job-source-note" style="margin-top:12px">{{ jobNotice }}</p>

      <div class="section-title">Coverage</div>
      <div class="list">
        <div v-for="c in record.components" :key="c.key" class="list-row">
          <span class="grow">
            <strong>{{ c.label }}</strong>
            <div class="sub">{{ WARRANTY_CATEGORY_LABEL[c.category] }} · {{ compTerm(c) }}<template v-if="c.notes"> · {{ c.notes }}</template></div>
          </span>
          <StatusBadge :status="WARRANTY_STATUS[componentStatus(c, undefined, record)]" />
        </div>
        <div v-if="!record.components.length" class="list-row muted">No parts on this record</div>
      </div>

      <div v-if="job || quote || (invoice && can.revenue)" class="section-title">Linked</div>
      <div v-if="job || quote || (invoice && can.revenue)" class="list">
        <NuxtLink v-if="job" :to="`/jobs/${job.id}`" class="list-row"><span class="grow"><strong>Job</strong><div class="sub">{{ job.description || job.serviceAddress }}</div></span><UIcon name="i-lucide-chevron-right" class="chev" /></NuxtLink>
        <NuxtLink v-if="quote" :to="`/q/${quote.id}`" class="list-row"><span class="grow"><strong>Quote #{{ quote.number }}</strong><div class="sub">{{ quote.title }}</div></span><UIcon name="i-lucide-chevron-right" class="chev" /></NuxtLink>
        <NuxtLink v-if="invoice && can.revenue" :to="`/invoices/${invoice.id}`" class="list-row"><span class="grow"><strong>Invoice</strong><div class="sub">From the job this coverage came from</div></span><UIcon name="i-lucide-chevron-right" class="chev" /></NuxtLink>
      </div>

      <div class="section-title">
        Claims <span class="count">{{ record.claims.length }}</span>
        <span class="spacer" />
        <button v-if="!record.voidedAt" class="btn soft sm" @click="openClaim">+ Log a claim</button>
      </div>
      <div class="list">
        <div v-for="claim in record.claims" :key="claim.id" class="list-row" style="display:block">
          <div class="row" style="gap:8px">
            <strong class="grow">{{ claim.note }}</strong>
            <span v-if="!claim.resolvedAt" class="claim-flag">Open</span>
            <span v-else class="muted" style="font-size:13px">Done</span>
          </div>
          <div class="sub">{{ dayLabel(claim.at.slice(0, 10)) }} · logged by {{ claim.byName }}<template v-if="claimComponentLabels(claim)"> · {{ claimComponentLabels(claim) }}</template></div>
          <div v-if="claim.resolution" class="sub" style="color:var(--ink)">Outcome: {{ claim.resolution }}</div>
          <div class="row" style="margin-top:8px;gap:8px">
            <NuxtLink v-if="claim.visitJobId" :to="`/jobs/${claim.visitJobId}`" class="btn soft sm">View visit job</NuxtLink>
            <button v-else class="btn soft sm" @click="bookVisit(claim)">Book claim visit</button>
            <button v-if="can.manage && !claim.resolvedAt" class="btn ghost sm" @click="openResolve(claim)">Add outcome</button>
          </div>
        </div>
        <div v-if="!record.claims.length" class="list-row muted">No claims yet</div>
      </div>

      <template v-if="can.manage && !record.voidedAt">
        <div class="section-title">Office</div>
        <div class="list">
          <button class="list-row" @click="openEdit"><span class="grow"><strong>Edit terms</strong><div class="sub">Start date, parts, terms, notes</div></span><UIcon name="i-lucide-chevron-right" class="chev" /></button>
          <button v-if="state.settings.warrantyTransferable" class="list-row" @click="pickingTransfer = true"><span class="grow"><strong>Transfer to a new homeowner</strong><div class="sub">The house sold; coverage moves with it</div></span><UIcon name="i-lucide-chevron-right" class="chev" /></button>
          <button class="list-row" @click="voiding = true"><span class="grow"><strong style="color:var(--red)">Void this warranty</strong><div class="sub">Coverage denied; the record stays for history</div></span><UIcon name="i-lucide-chevron-right" class="chev" /></button>
        </div>
      </template>
      <div v-if="can.manage && hasOpenClaim(record)" class="muted money-hint">Honored claim visits are booked as normal jobs at $0 with no invoice; anything found that isn't covered becomes a normal paid job.</div>
    </div>

    <!-- log a claim -->
    <div v-if="claiming" class="sheet-backdrop" @click.self="claiming = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Log a claim</h2><button class="btn ghost sm" @click="claiming = false">Cancel</button></div>
        <label class="field"><span>What did the customer report?</span><textarea v-model="claimNote" class="input" rows="3" :placeholder="copy.claimPlaceholder" /></label>
        <div style="margin-top:8px"><DictateButton v-model="claimNote" /></div>
        <div class="section-title" style="margin-top:14px">Parts involved</div>
        <div class="list">
          <label v-for="c in record.components" :key="c.key" class="list-row" style="cursor:pointer">
            <input type="checkbox" :value="c.key" v-model="claimKeys" style="width:20px;height:20px">
            <span class="grow"><strong>{{ c.label }}</strong><div class="sub">{{ compTerm(c) }}</div></span>
            <StatusBadge :status="WARRANTY_STATUS[componentStatus(c, undefined, record)]" />
          </label>
        </div>
        <button class="btn primary block" style="margin-top:16px;min-height:54px" :disabled="!claimNote.trim()" @click="logClaim">Log claim</button>
      </div>
    </div>

    <!-- claim outcome -->
    <div v-if="resolving" class="sheet-backdrop" @click.self="resolving = null">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Claim outcome</h2><button class="btn ghost sm" @click="resolving = null">Cancel</button></div>
        <div class="row" style="flex-wrap:wrap;gap:8px;margin-bottom:12px">
          <button v-for="o in OUTCOME_CHIPS" :key="o" class="btn soft sm" @click="resolutionText = o">{{ o }}</button>
        </div>
        <label class="field"><span>What happened on the visit?</span><textarea v-model="resolutionText" class="input" rows="3" :placeholder="garage ? 'e.g. Replaced the spring under warranty, no charge' : 'e.g. What was done on the visit'" /></label>
        <div style="margin-top:8px"><DictateButton v-model="resolutionText" /></div>
        <button class="btn primary block" style="margin-top:16px;min-height:54px" @click="saveResolution">Save outcome</button>
      </div>
    </div>

    <!-- edit terms -->
    <div v-if="editing" class="sheet-backdrop" @click.self="editing = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Edit warranty</h2><button class="btn ghost sm" @click="editing = false">Cancel</button></div>
        <div class="card pad grid2" style="margin-bottom:14px">
          <div class="field"><label for="w-edit-start">Start date</label><DateField id="w-edit-start" v-model="editStart" /></div>
          <label class="field"><span>Package / option name</span><input v-model="editOptionName" class="input"></label>
          <label class="field" style="grid-column:1/-1"><span>Notes</span><textarea v-model="editNotes" class="input" rows="2" /></label>
        </div>
        <WarrantyEditor v-model="editDrafts" :start-date="editStart" />
        <p v-if="editProblem" class="warn-box" role="alert" style="margin-top:12px">{{ editProblem }}</p>
        <button class="btn primary block" style="margin-top:16px;min-height:54px" :disabled="editSaving" @click="saveEdit">Save changes</button>
      </div>
    </div>

    <!-- void -->
    <div v-if="voiding" class="sheet-backdrop" @click.self="voiding = false">
      <div class="sheet" role="alertdialog" aria-labelledby="void-h">
        <div class="grab" />
        <h2 id="void-h" class="void-title">Void this warranty?</h2>
        <p style="margin:0 0 12px;color:var(--ink-2)">Coverage is denied from here on. The record stays in the register so the next person answering the phone can see why.</p>
        <label class="field"><span>Reason (required)</span><textarea v-model="voidReason" class="input" rows="2" placeholder="e.g. Sale unwound and refunded" /></label>
        <button class="btn danger block" style="margin-top:14px;min-height:54px" :disabled="!voidReason.trim()" @click="doVoid">Void warranty</button>
        <button class="btn block" style="margin-top:8px" @click="voiding = false">Keep it</button>
      </div>
    </div>

    <CustomerPicker v-if="pickingTransfer" @pick="onTransferPick" @new="onPickerNew" @close="pickingTransfer = false" />
  </div>
  <div v-else-if="!isNew" class="page empty"><h2>Warranty record not found</h2><NuxtLink to="/warranties" class="btn" style="margin-top:12px">Back to warranties</NuxtLink></div>
</template>

<style scoped>
.info { padding: 16px; margin-top: 4px; min-width: 0; overflow-x: hidden; }
.addr { font-size: var(--qm-text-lg); margin-top: 8px; overflow-wrap: anywhere; }
.warranty-notes { white-space: pre-wrap; overflow-wrap: anywhere; word-break: break-word; margin: 12px 0 0; color: var(--ink-2); max-width: 100%; }
.page { overflow-x: hidden; min-width: 0; }
.actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(72px, 1fr)); gap: 8px; margin-top: 14px; }
.act { display: grid; justify-items: center; gap: 4px; padding: 8px 6px; min-height: 64px; background: var(--bg); border-radius: var(--qm-radius-lg); font-size: var(--qm-text-sm); font-weight: 700; color: var(--blue); }
.back-btn { padding-left: 4px; }
.topbar h1 { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; white-space: normal; overflow-wrap: anywhere; text-overflow: unset; line-height: 1.2; }
.chev { width: 20px; height: 20px; color: var(--ink-3); flex: 0 0 auto; }
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.claim-flag { flex: 0 0 auto; font-size: 12px; font-weight: 700; color: var(--gold-ink); background: var(--gold-soft); border-radius: var(--radius-full); padding: 2px 8px; white-space: nowrap; }
.list-row:disabled { opacity: .45; }
.list :deep(.sub), .list .sub { white-space: normal; }
.section-title { text-transform: none; letter-spacing: 0; font-size: 22px; font-weight: 600; color: var(--ink); }
.void-title { font-size: var(--qm-text-xl); margin: 4px 0 8px; }
.create-record { margin-top: 22px; }
.money-hint { font-size: var(--qm-text-sm); margin-top: 14px; }
</style>
