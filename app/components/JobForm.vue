<script setup lang="ts">
import { discountProblem } from '../../shared/utils/linePricing'
// Create or edit a job. Works on a copy: nothing is saved until the button at
// the bottom is tapped. The company has closed days (Sundays by default), so
// a date on one shows a warning right away and asks again before saving.
import type { Job, SavedCustomer } from '~/utils/types'
import { pickDetails } from '~/utils/customers'
import { ARRIVAL_WINDOWS, closedDaysOf, dayKey, dayLabel, isClosedDay, jobTotal, weekdayName } from '~/utils/jobs'
import { money } from '~/utils/helpers'
import { CUSTOMER_NAME_HINT_AT, CUSTOMER_NAME_MAX } from '~/utils/names'
import { memberLabel } from '~/composables/useTeam'
import { fitTextarea } from '~/utils/autoGrow'
import { formatJobAssignees, jobAssigneeIds, jobAssigneeNames, writeJobAssignees } from '~/utils/jobAssignees'

const { copy } = useTrade()

const props = defineProps<{ job: Job, mode: 'create' | 'edit' | 'quick-bill' }>()
const emit = defineEmits<{ save: [job: Job, opts: { sendConfirmation: boolean }], cancel: [] }>()

const { state, equipmentFor } = useStore()
const quick = props.mode === 'quick-bill'
const foot = ref<HTMLElement>()
// Keep the sync chip and toasts above the docked Create invoice bar.
if (quick) useBarHeight(foot, '--actionbar-h')
const completedDay = ref(dayKey())
const route = useRoute()
const draftKey = computed(() => props.mode === 'create' ? `qm.jobNewDraft:${route.fullPath}` : '')
function readCreateDraft(): Job | null {
  if (!draftKey.value || typeof sessionStorage === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(draftKey.value)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Job
    if (!parsed || typeof parsed !== 'object') return null
    // A draft left behind after Create job must not reopen that saved job.
    // Saving it again would update the first job instead of making a new one.
    if (parsed.id && state.jobs.some((job) => job.id === parsed.id)) {
      try { sessionStorage.removeItem(draftKey.value) } catch { /* private mode */ }
      return null
    }
    return parsed
  } catch {
    return null
  }
}
function writeCreateDraft() {
  if (!draftKey.value || typeof sessionStorage === 'undefined') return
  try { sessionStorage.setItem(draftKey.value, JSON.stringify(toRaw(j))) } catch { /* private mode */ }
}
let draftClosed = false
function clearCreateDraft() {
  draftClosed = true
  if (!draftKey.value || typeof sessionStorage === 'undefined') return
  try { sessionStorage.removeItem(draftKey.value) } catch { /* private mode */ }
}
const restored = readCreateDraft()
const j = reactive<Job>(structuredClone(toRaw(restored ?? props.job)))
if (j.notes == null) j.notes = ''
if (props.mode === 'create') {
  watch(j, () => { if (!draftClosed) writeCreateDraft() }, { deep: true })
}
writeJobAssignees(j, jobAssigneeIds(j), jobAssigneeNames(j))
const notes = computed({
  get: () => j.notes ?? '',
  set: (value: string) => { j.notes = value },
})
const notesField = ref<HTMLTextAreaElement>()
function growNotes(el: EventTarget | HTMLTextAreaElement | null | undefined = notesField.value) {
  fitTextarea(el)
}
watch(notes, () => { void nextTick(() => growNotes()) }, { immediate: true, flush: 'post' })
onMounted(() => {
  growNotes()
  void document.fonts?.ready.then(() => growNotes())
})
const nameInput = ref<HTMLInputElement>()
const completedField = ref<{ commit: () => boolean, focus: () => void }>()
const itemsEditor = ref<{ focusProblem: (kind: 'name' | 'money') => void }>()
const nameInvalid = ref(false)
const nameMessage = ref('')
const completedMessage = ref('')
const itemProblem = ref<'' | 'name' | 'money'>('')
const itemMessage = ref('')
const { members, refresh } = useTeam()
const { can, session } = useSession()
const crewLocked = computed(() => session.member?.role === 'tech')
const crewLabel = computed(() => formatJobAssignees(j))
function partsCostNum(raw: string): number | undefined {
  if (raw.trim() === '') return undefined
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0) return undefined
  return n
}
const customerEquipment = computed(() => j.customerId ? equipmentFor(j.customerId) : [])
watch(() => j.customerId, () => { if (j.equipmentId && !customerEquipment.value.some((e) => e.id === j.equipmentId)) j.equipmentId = undefined })
onMounted(refresh)

// ---- customer
const picking = ref(false)
function chooseCustomer(c: SavedCustomer) {
  picking.value = false
  j.customerId = c.id
  Object.assign(j.customer, pickDetails(c))
  if (!j.serviceAddress.trim()) j.serviceAddress = c.address
}
function newCustomer() {
  picking.value = false
  j.customerId = undefined
  Object.assign(j.customer, { name: '', phone: '', email: '', address: '' })
}
// The service address follows the customer's address until someone edits it.
let addrTouched = !!j.serviceAddress.trim() && j.serviceAddress !== j.customer.address
watch(() => j.customer.address, (a, old) => { if (!addrTouched || j.serviceAddress === old) j.serviceAddress = a })
const touchAddr = () => { addrTouched = true }

// ---- assignees (equal; no lead/helper)
const assigneeIds = computed({
  get: () => jobAssigneeIds(j),
  set: (ids: string[]) => {
    const prevIds = jobAssigneeIds(j)
    const prevNames = jobAssigneeNames(j)
    const names = ids.map((id) => {
      const m = members.value.find((x) => x.userId === id)
      if (m) return memberLabel(m)
      const i = prevIds.indexOf(id)
      return i >= 0 ? (prevNames[i] || 'Former team member') : 'Former team member'
    })
    writeJobAssignees(j, ids, names)
  },
})
const missingAssignees = computed(() => {
  const ids = jobAssigneeIds(j)
  const names = jobAssigneeNames(j)
  return ids.flatMap((id, i) => members.value.some((m) => m.userId === id) ? [] : [{ userId: id, name: names[i] || 'Former team member' }])
})

// ---- schedule
// A text date plus the shared calendar (see DateField). Stored as YYYY-MM-DD.
const dateInvalid = ref(false)
const dateField = ref<{ commit: () => boolean }>()
// Quick bill warns on the completion date. A normal job warns on the schedule date.
const dated = computed(() => quick ? completedDay.value : j.scheduledDate)
const closedDay = computed(() => isClosedDay(dated.value, closedDaysOf(state.settings)))
const dayName = computed(() => weekdayName(dated.value))
/** Closed-day texts, in the company's own name (settings), never a hard-coded one. */
const closedNote = computed(() => {
  const name = state.settings.businessName
  return name ? `${name} is closed on ${dayName.value}s.` : `We are closed on ${dayName.value}s.`
})
const closedHeading = computed(() => {
  const name = state.settings.businessName
  return name ? `${name} is closed ${dayName.value}s` : `We are closed ${dayName.value}s`
})
// Stay mounted (v-show). An interpolation compiles to a TEXT patch, which sets
// textContent and adds/removes a text node; that childList change closes the
// iPhone picker. Write the sentence onto the node this span already has.
const closedText = ref<HTMLElement>()
const closedTextQuick = ref<HTMLElement>()
function paintClosedNote() {
  if (!closedDay.value) return
  const node = (quick ? closedTextQuick.value : closedText.value)?.firstChild
  if (!node) return
  const msg = `${dayLabel(dated.value)} is a ${dayName.value}. ${closedNote.value}`
  if (node.nodeValue !== msg) node.nodeValue = msg
}
watch(() => (closedDay.value ? `${dated.value}|${closedNote.value}` : ''), paintClosedNote, { flush: 'post' })
onMounted(paintClosedNote)
const dateChanged = computed(() => j.scheduledDate !== props.job.scheduledDate || j.arrivalWindow !== props.job.arrivalWindow)

// ---- confirmation email (new jobs with a date)
const hasEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(j.customer.email.trim()))
const sendConfirmation = ref(true)
const offerConfirmation = computed(() => props.mode === 'create' && !!j.scheduledDate)

// ---- save
const error = ref('')
const askClosedDay = ref(false)
function clearQuickErrors() {
  nameInvalid.value = false
  nameMessage.value = ''
  completedMessage.value = ''
  itemProblem.value = ''
  itemMessage.value = ''
}
watch(() => j.customer.name, (name) => { if (name.trim()) { nameInvalid.value = false; nameMessage.value = '' } })
watch(() => j.items.map((i) => `${i.name}|${i.qty}|${i.price}|${i.discount?.value}|${i.discount?.type}`).join(';'), () => { itemProblem.value = ''; itemMessage.value = '' })
function trySave() {
  error.value = ''
  clearQuickErrors()
  if (!quick) {
    if (dateField.value && !dateField.value.commit()) { error.value = 'Enter a date like 12/31/2026 or 2026-12-31.'; return }
    if (dateInvalid.value) { error.value = 'Enter a date like 12/31/2026 or 2026-12-31.'; return }
  } else if (completedField.value && !completedField.value.commit()) {
    completedField.value.focus()
    return
  }
  if (quick && (!completedDay.value || completedDay.value > dayKey())) {
    completedMessage.value = 'Choose today or an earlier completion date.'
    completedField.value?.focus()
    return
  }
  if (!j.customer.name.trim()) {
    if (quick) {
      nameInvalid.value = true
      nameMessage.value = 'Add the customer’s name.'
      nextTick(() => nameInput.value?.focus())
    } else error.value = 'Add the customer’s name.'
    return
  }
  if (!j.description.trim() && !j.items.length) { error.value = 'Add a description or at least one line item.'; return }
  if (j.items.some(i => discountProblem(i) || (i.discount && (!Number.isFinite(i.price) || i.price < 0 || !Number.isFinite(i.qty) || i.qty <= 0)))) {
    error.value = 'Check the quantity, price and discount on each discounted line.'
    return
  }
  if (j.items.some((i) => !i.name.trim())) {
    if (quick) {
      itemProblem.value = 'name'
      itemMessage.value = 'Every line item needs a name.'
      nextTick(() => itemsEditor.value?.focusProblem('name'))
    } else error.value = 'Every line item needs a name.'
    return
  }
  if (quick) {
    if (!can.revenue) return
    const total = jobTotal(j)
    if (j.items.some(i => !Number.isFinite(i.qty) || i.qty <= 0 || !Number.isFinite(i.price))
      || !Number.isSafeInteger(Math.round(total * 100)) || Math.round(total * 100) <= 0) {
      itemProblem.value = 'money'
      itemMessage.value = 'Enter a positive quantity and a price for each item. The total must be at least one cent.'
      nextTick(() => itemsEditor.value?.focusProblem('money'))
      return
    }
    j.completedAt = completedDay.value === dayKey() ? new Date().toISOString() : new Date(completedDay.value + 'T12:00:00').toISOString()
  }
  if (closedDay.value && (quick || props.mode === 'create' || dateChanged.value)) { askClosedDay.value = true; return }
  save()
}
function save() {
  askClosedDay.value = false
  j.notes = (j.notes ?? '').trim()
  if (crewLocked.value) writeJobAssignees(j, jobAssigneeIds(props.job), jobAssigneeNames(props.job))
  else writeJobAssignees(j, jobAssigneeIds(j), jobAssigneeNames(j))
  j.updatedAt = new Date().toISOString()
  clearCreateDraft()
  emit('save', structuredClone(toRaw(j)), { sendConfirmation: offerConfirmation.value && hasEmail.value && sendConfirmation.value })
}
function pickAnotherDay() {
  askClosedDay.value = false
  nextTick(() => quick ? completedField.value?.focus() : document.querySelector<HTMLInputElement>('#job-date')?.focus())
}
</script>

<template>
  <div class="job-form" :class="{ quick }">
    <div class="section-title">
      Customer
      <span class="spacer" />
      <button type="button" class="btn ghost sm" style="text-transform:none;letter-spacing:0" @click="picking = true">{{ j.customerId ? 'Change' : 'Choose saved' }}</button>
    </div>
    <div class="card pad grid2">
      <label class="field"><span>Name</span><input ref="nameInput" v-model="j.customer.name" class="input" autocapitalize="words" :maxlength="CUSTOMER_NAME_MAX" placeholder="Jane Smith" :aria-invalid="nameInvalid ? 'true' : undefined" :aria-describedby="nameInvalid ? 'customer-name-err' : undefined"><small v-if="nameInvalid" id="customer-name-err" class="field-err" role="alert">{{ nameMessage }}</small><small v-if="j.customer.name.length >= CUSTOMER_NAME_HINT_AT" class="name-limit" role="status">{{ j.customer.name.length }}/{{ CUSTOMER_NAME_MAX }} characters</small></label>
      <label class="field"><span>Mobile</span><input v-model="j.customer.phone" class="input" type="tel" inputmode="tel" placeholder="469-555-0100"></label>
      <label class="field"><span>Email</span><input v-model="j.customer.email" class="input" type="email" inputmode="email" autocapitalize="off" placeholder="jane@email.com"></label>
      <label class="field"><span>Service address</span><AddressInput v-model="j.serviceAddress" @update:model-value="touchAddr" /></label>
      <label v-if="!quick" class="field"><span>Equipment</span>
        <select v-model="j.equipmentId" class="input">
          <option value="">Not specified</option>
          <option v-for="e in customerEquipment" :key="e.id" :value="e.id">{{ e.kind === 'door' ? 'Door' : 'Opener' }} · {{ [e.brand, e.model, e.size].filter(Boolean).join(' ') || 'Unnamed' }}</option>
        </select>
      </label>
    </div>

    <template v-if="quick">
      <h2 class="section-title">Work completed</h2>
      <div class="card pad">
        <div class="field">
          <label for="work-completed" class="sr-only">Work completed</label>
          <DateField id="work-completed" ref="completedField" v-model="completedDay" :max="dayKey()" :invalid="!!completedMessage" described-by="work-completed-range" @invalid="completedMessage = ''" />
          <small v-if="completedMessage" id="work-completed-range" class="field-err" role="alert">{{ completedMessage }}</small>
        </div>
        <p v-show="closedDay" class="warn-box" role="alert" style="margin:12px 0 0">
          <span aria-hidden="true">⚠️</span>
          <span ref="closedTextQuick">Closed</span>
        </p>
      </div>
    </template>
    <div v-if="!quick" class="section-title">Schedule</div>
    <div v-if="!quick" class="card pad sched">
      <div class="grid2">
        <div class="field"><label for="job-date">Date</label><DateField id="job-date" ref="dateField" v-model="j.scheduledDate" @invalid="dateInvalid = $event" /></div>
      </div>
      <div class="field" style="margin-top:14px">
        <span>Assigned to</span>
        <p v-if="crewLocked" class="crew-read" data-testid="assignee-readonly">{{ crewLabel }}</p>
        <AssigneePicker v-else v-model="assigneeIds" :members="members" :extras="missingAssignees" />
      </div>
      <!-- v-show: a v-if here mounts a node on input and iPhone Safari closes the date picker. -->
      <p v-show="closedDay" class="warn-box" role="alert" style="margin:12px 0 0">
        <span aria-hidden="true">⚠️</span>
        <span ref="closedText">Closed</span>
      </p>
      <div class="field" style="margin-top:14px">
        <span>Arrival window</span>
        <div class="pills" role="group" aria-label="Arrival window presets">
          <button v-for="w in ARRIVAL_WINDOWS" :key="w" type="button" :class="{ on: j.arrivalWindow === w }" style="text-transform:none" @click="j.arrivalWindow = j.arrivalWindow === w ? '' : w">{{ w }}</button>
        </div>
        <input v-model="j.arrivalWindow" class="input" style="margin-top:8px" placeholder="Or type one, e.g. 1–3 PM" aria-label="Arrival window">
      </div>
    </div>

    <div class="section-title">Work</div>
    <div v-if="!quick" class="card pad">
      <label class="field"><span>Description</span><textarea v-model="j.description" class="input" rows="2" :placeholder="copy.jobDescriptionPlaceholder" /></label>
    </div>
    <div class="card pad" style="margin-top:10px">
      <div class="field">
        <div class="note-head"><label for="job-form-notes">Job notes (only your team sees these)</label><DictateButton v-model="notes" /></div>
        <textarea id="job-form-notes" ref="notesField" v-model="notes" class="input job-notes" rows="3" placeholder="Gate code, parking, what the tech should know…" data-testid="job-form-notes" @input="growNotes($event.target)" />
      </div>
    </div>
    <div style="margin-top:10px"><LineItemsEditor ref="itemsEditor" v-model="j.items" :problem="itemProblem" :problem-message="itemMessage" /></div>
    <label v-if="can.revenue" class="field" style="margin-top:12px">
      <span>One-off parts cost</span>
      <div class="money-in"><span>$</span><input :value="j.partsCost ?? ''" class="input" inputmode="decimal" placeholder="optional" aria-label="One-off parts cost" data-testid="job-parts-cost" @input="j.partsCost = partsCostNum(($event.target as HTMLInputElement).value)"></div>
    </label>

    <!-- Create-only, and mounted for the life of the form. v-if on the date used to
         remove one node and add one inside job-form on input; that dismissed the
         iPhone picker (#221) and still shifts this calendar. -->
    <label v-if="mode === 'create'" v-show="offerConfirmation" class="confirm-row card pad" :class="{ off: !hasEmail }">
      <input type="checkbox" :checked="hasEmail && sendConfirmation" :disabled="!hasEmail" @change="sendConfirmation = ($event.target as HTMLInputElement).checked">
      <span>
        <strong>Send confirmation email</strong>
        <span class="muted sub">{{ hasEmail ? `Date, arrival window and address to ${j.customer.email.trim()}` : 'Add the customer’s email to send one' }}</span>
      </span>
    </label>

    <p v-if="error" class="err" role="alert">{{ error }}</p>
    <div ref="foot" class="form-foot" :class="{ dock: quick }">
      <span v-if="can.revenue" class="muted">Total <strong class="tabular" style="color:var(--ink)">{{ money(jobTotal(j)) }}</strong></span>
      <span class="spacer" />
      <button type="button" class="btn" @click="clearCreateDraft(); emit('cancel')">Cancel</button>
      <button type="button" class="btn primary big-btn" @click="trySave">{{ quick ? 'Create invoice' : mode === 'create' ? 'Create job' : 'Save' }}</button>
    </div>

    <div v-if="askClosedDay" class="sheet-backdrop" @click.self="askClosedDay = false">
      <div class="sheet sunday" role="alertdialog" aria-labelledby="sunday-h">
        <div class="grab" />
        <h2 id="sunday-h">{{ closedHeading }}</h2>
        <p v-if="quick">{{ dayLabel(completedDay) }} is a {{ dayName }}. Create this invoice for a {{ dayName }} anyway?</p>
        <p v-else>{{ dayLabel(j.scheduledDate) }} is a {{ dayName }}. Schedule this job on a {{ dayName }} anyway?</p>
        <button type="button" class="btn primary block big-btn" @click="pickAnotherDay">Pick another day</button>
        <button type="button" class="btn block" style="margin-top:8px" @click="save">{{ quick ? 'Create invoice anyway' : `Schedule on ${dayName} anyway` }}</button>
      </div>
    </div>
    <CustomerPicker v-if="picking" @pick="chooseCustomer" @new="newCustomer" @close="picking = false" />
  </div>
</template>

<style scoped>
.pad { padding: var(--space-4); }
.crew-read { margin: 6px 0 0; font-weight: 600; overflow-wrap: anywhere; }
.note-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 44px; }
.note-head label { font-weight: 600; font-size: var(--text-md); color: var(--ink-2); }
.job-notes { white-space: pre-wrap; overflow-wrap: anywhere; min-height: 88px; overflow: hidden; resize: none; }
.name-limit { display: block; margin: var(--space-1) 2px 0; color: var(--color-text-muted); font-size: var(--qm-text-xs); text-align: right; }
select.input { appearance: auto; }
.confirm-row { display: flex; gap: 12px; align-items: flex-start; margin-top: 18px; cursor: pointer; }
.confirm-row input { width: 22px; height: 22px; margin-top: 2px; flex: 0 0 22px; accent-color: var(--green); }
.confirm-row .sub { display: block; font-size: var(--text-md); margin-top: 2px; }
.confirm-row.off { opacity: .6; }
.err, .field-err { color: var(--red); font-weight: 600; }
.err { margin: 14px 4px 0; }
.field-err { display: block; margin: 6px 2px 0; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.form-foot { display: flex; align-items: center; gap: 10px; margin-top: 22px; }
.form-foot.dock {
  position: sticky; bottom: var(--tabbar-h, calc(var(--safe-bottom) + var(--tabbar))); z-index: 24;
  flex-wrap: wrap; gap: 6px; margin: 22px calc(-1 * var(--space-4)) 0;
  padding: 8px var(--space-4);
  background: var(--color-surface); border-top: 1px solid var(--line);
}
.dock .muted strong { display: block; }
.form-foot.dock .btn { padding-inline: 10px; }
.form-foot.dock .big-btn { flex: 1 1 auto; max-width: 240px; min-height: 46px; font-size: var(--text-body); }
@media (min-width: 1024px) {
  .form-foot.dock { bottom: 0; padding-bottom: calc(var(--safe-bottom) + 8px); }
}
.big-btn { min-height: 54px; font-size: var(--qm-text-lg); padding: 0 24px; border-radius: var(--qm-radius-lg); }
.sunday h2 { font-size: var(--qm-text-2xl); margin: 4px 0 8px; }
.sunday p { margin: 0 0 18px; font-size: var(--text-body); color: var(--ink-2); }
</style>
