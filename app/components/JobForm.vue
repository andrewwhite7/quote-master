<script setup lang="ts">
// Create or edit a job. Works on a copy: nothing is saved until the button at
// the bottom is tapped. The company has closed days (Sundays by default), so
// a date on one shows a warning right away and asks again before saving.
import type { Job, SavedCustomer } from '~/utils/types'
import { pickDetails } from '~/utils/customers'
import { ARRIVAL_WINDOWS, closedDaysOf, dayKey, dayLabel, isClosedDay, jobTotal, weekdayName } from '~/utils/jobs'
import { money } from '~/utils/helpers'
import { CUSTOMER_NAME_HINT_AT, CUSTOMER_NAME_MAX } from '~/utils/names'
import { memberLabel } from '~/composables/useTeam'

const props = defineProps<{ job: Job, mode: 'create' | 'edit' | 'quick-bill' }>()
const emit = defineEmits<{ save: [job: Job, opts: { sendConfirmation: boolean }], cancel: [] }>()

const quick = props.mode === 'quick-bill'
const completedDay = ref(dayKey())
const j = reactive<Job>(structuredClone(toRaw(props.job)))
const { members, refresh } = useTeam()
const { state, equipmentFor } = useStore()
const { can } = useSession()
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

// ---- assignee
const assignee = computed({
  get: () => j.assigneeId,
  set: (id: string) => {
    j.assigneeId = id
    const m = members.value.find((x) => x.userId === id)
    j.assigneeName = m ? memberLabel(m) : ''
  },
})
// Assigned to someone who's no longer on the team list: still show them.
const missingAssignee = computed(() => j.assigneeId && !members.value.some((m) => m.userId === j.assigneeId) ? j.assigneeName || 'Former team member' : '')

// ---- schedule
// A text date plus the shared calendar (see DateField). Stored as YYYY-MM-DD.
const dateInvalid = ref(false)
const dateField = ref<{ commit: () => boolean }>()
const closedDay = computed(() => isClosedDay(j.scheduledDate, closedDaysOf(state.settings)))
const dayName = computed(() => weekdayName(j.scheduledDate))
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
function paintClosedNote() {
  if (!closedDay.value) return
  const node = closedText.value?.firstChild
  if (!node) return
  const msg = `${dayLabel(j.scheduledDate)} is a ${dayName.value}. ${closedNote.value}`
  if (node.nodeValue !== msg) node.nodeValue = msg
}
watch(() => (closedDay.value ? `${j.scheduledDate}|${closedNote.value}` : ''), paintClosedNote, { flush: 'post' })
onMounted(paintClosedNote)
const dateChanged = computed(() => j.scheduledDate !== props.job.scheduledDate || j.arrivalWindow !== props.job.arrivalWindow)

// ---- confirmation email (new jobs with a date)
const hasEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(j.customer.email.trim()))
const sendConfirmation = ref(true)
const offerConfirmation = computed(() => props.mode === 'create' && !!j.scheduledDate)

// ---- save
const error = ref('')
const askClosedDay = ref(false)
function trySave() {
  error.value = ''
  if (dateField.value && !dateField.value.commit()) { error.value = 'Enter a date like 12/31/2026 or 2026-12-31.'; return }
  if (dateInvalid.value) { error.value = 'Enter a date like 12/31/2026 or 2026-12-31.'; return }
  if (!j.customer.name.trim()) { error.value = 'Add the customer’s name.'; return }
  if (!j.description.trim() && !j.items.length) { error.value = 'Add a description or at least one line item.'; return }
  if (j.items.some((i) => !i.name.trim())) { error.value = 'Every line item needs a name.'; return }
  if (quick) {
    if (!can.revenue) return
    if (!completedDay.value || completedDay.value > dayKey()) { error.value = 'Choose today or an earlier completion date.'; return }
    const total = jobTotal(j)
    if (j.items.some(i => !Number.isFinite(i.qty) || i.qty <= 0 || !Number.isFinite(i.price))
      || !Number.isSafeInteger(Math.round(total * 100)) || Math.round(total * 100) <= 0) {
      error.value = 'Enter a positive quantity and a price for each item. The total must be at least one cent.'
      return
    }
    j.completedAt = completedDay.value === dayKey() ? new Date().toISOString() : new Date(completedDay.value + 'T12:00:00').toISOString()
  }
  if (closedDay.value && (props.mode === 'create' || dateChanged.value)) { askClosedDay.value = true; return }
  save()
}
function save() {
  askClosedDay.value = false
  j.updatedAt = new Date().toISOString()
  emit('save', structuredClone(toRaw(j)), { sendConfirmation: offerConfirmation.value && hasEmail.value && sendConfirmation.value })
}
function pickAnotherDay() {
  askClosedDay.value = false
  nextTick(() => document.querySelector<HTMLInputElement>('#job-date')?.focus())
}
</script>

<template>
  <div class="job-form">
    <div class="section-title">
      Customer
      <span class="spacer" />
      <button type="button" class="btn ghost sm" style="text-transform:none;letter-spacing:0" @click="picking = true">{{ j.customerId ? 'Change' : 'Choose saved' }}</button>
    </div>
    <div class="card pad grid2">
      <label class="field"><span>Name</span><input v-model="j.customer.name" class="input" autocapitalize="words" :maxlength="CUSTOMER_NAME_MAX" placeholder="Jane Smith"><small v-if="j.customer.name.length >= CUSTOMER_NAME_HINT_AT" class="name-limit" role="status">{{ j.customer.name.length }}/{{ CUSTOMER_NAME_MAX }} characters</small></label>
      <label class="field"><span>Mobile</span><input v-model="j.customer.phone" class="input" type="tel" inputmode="tel" placeholder="469-555-0100"></label>
      <label class="field"><span>Email</span><input v-model="j.customer.email" class="input" type="email" inputmode="email" autocapitalize="off" placeholder="jane@email.com"></label>
      <label class="field"><span>Service address</span><AddressInput v-model="j.serviceAddress" @update:model-value="touchAddr" /></label>
      <label class="field"><span>Equipment</span>
        <select v-model="j.equipmentId" class="input">
          <option value="">Not specified</option>
          <option v-for="e in customerEquipment" :key="e.id" :value="e.id">{{ e.kind === 'door' ? 'Door' : 'Opener' }} · {{ [e.brand, e.model, e.size].filter(Boolean).join(' ') || 'Unnamed' }}</option>
        </select>
      </label>
    </div>

    <label v-if="quick" class="field mt-3">
      <span>Work completed</span>
      <input v-model="completedDay" class="input" type="date" :max="dayKey()">
    </label>
    <div v-if="!quick" class="section-title">Schedule</div>
    <div v-if="!quick" class="card pad sched">
      <div class="grid2">
        <div class="field"><label for="job-date">Date</label><DateField id="job-date" ref="dateField" v-model="j.scheduledDate" @invalid="dateInvalid = $event" /></div>
        <label class="field">
          <span>Assigned to</span>
          <select v-model="assignee" class="input">
            <option value="">Unassigned</option>
            <option v-if="missingAssignee" :value="j.assigneeId">{{ missingAssignee }}</option>
            <option v-for="m in members" :key="m.userId" :value="m.userId">{{ memberLabel(m) }}</option>
          </select>
        </label>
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
      <label class="field"><span>Description</span><textarea v-model="j.description" class="input" rows="2" placeholder="Broken spring, door won’t open. Diagnose and repair." /></label>
    </div>
    <div style="margin-top:10px"><LineItemsEditor v-model="j.items" /></div>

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
    <div class="form-foot">
      <span v-if="can.revenue" class="muted">Total <strong class="tabular" style="color:var(--ink)">{{ money(jobTotal(j)) }}</strong></span>
      <span class="spacer" />
      <button type="button" class="btn" @click="emit('cancel')">Cancel</button>
      <button type="button" class="btn primary big-btn" @click="trySave">{{ quick ? 'Create invoice' : mode === 'create' ? 'Create job' : 'Save' }}</button>
    </div>

    <div v-if="askClosedDay" class="sheet-backdrop" @click.self="askClosedDay = false">
      <div class="sheet sunday" role="alertdialog" aria-labelledby="sunday-h">
        <div class="grab" />
        <h2 id="sunday-h">{{ closedHeading }}</h2>
        <p>{{ dayLabel(j.scheduledDate) }} is a {{ dayName }}. Schedule this job on a {{ dayName }} anyway?</p>
        <button type="button" class="btn primary block big-btn" @click="pickAnotherDay">Pick another day</button>
        <button type="button" class="btn block" style="margin-top:8px" @click="save">Schedule on {{ dayName }} anyway</button>
      </div>
    </div>
    <CustomerPicker v-if="picking" @pick="chooseCustomer" @new="newCustomer" @close="picking = false" />
  </div>
</template>

<style scoped>
.pad { padding: var(--space-4); }
.name-limit { display: block; margin: var(--space-1) 2px 0; color: var(--color-text-muted); font-size: var(--qm-text-xs); text-align: right; }
select.input { appearance: auto; }
.confirm-row { display: flex; gap: 12px; align-items: flex-start; margin-top: 18px; cursor: pointer; }
.confirm-row input { width: 22px; height: 22px; margin-top: 2px; flex: 0 0 22px; accent-color: var(--green); }
.confirm-row .sub { display: block; font-size: var(--text-md); margin-top: 2px; }
.confirm-row.off { opacity: .6; }
.err { color: var(--red); font-weight: 600; margin: 14px 4px 0; }
.form-foot { display: flex; align-items: center; gap: 10px; margin-top: 22px; }
.big-btn { min-height: 54px; font-size: var(--qm-text-lg); padding: 0 24px; border-radius: var(--qm-radius-lg); }
.sunday h2 { font-size: var(--qm-text-2xl); margin: 4px 0 8px; }
.sunday p { margin: 0 0 18px; font-size: var(--text-body); color: var(--ink-2); }
</style>
