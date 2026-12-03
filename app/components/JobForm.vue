<script setup lang="ts">
// Create or edit a job. Works on a copy: nothing is saved until the button at
// the bottom is tapped. True Safe is closed Sundays, so a Sunday date shows a
// warning right away and asks again before saving.
import type { Job, SavedCustomer } from '~/utils/types'
import { pickDetails } from '~/utils/customers'
import { ARRIVAL_WINDOWS, dayLabel, isSunday, jobTotal } from '~/utils/jobs'
import { money } from '~/utils/helpers'
import { memberLabel } from '~/composables/useTeam'

const props = defineProps<{ job: Job, mode: 'create' | 'edit' }>()
const emit = defineEmits<{ save: [job: Job, opts: { sendConfirmation: boolean }], cancel: [] }>()

const j = reactive<Job>(structuredClone(toRaw(props.job)))
const { members, refresh } = useTeam()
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
// A text date: iOS's native date input rejects typed dates. Accept the two
// formats people actually type and keep the stored value as YYYY-MM-DD.
const dateText = ref(j.scheduledDate)
const dateInput = ref<HTMLInputElement>()
const nativePicker = ref<HTMLInputElement>()
const dateError = ref('')
watch(() => j.scheduledDate, (v) => { if (v !== dateText.value) dateText.value = v })
function parseDate(value: string): string | null {
  const s = value.trim()
  if (!s) return ''
  const pad = (n: string | number) => String(n).padStart(2, '0')
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/)
  let y: string, mo: string, d: string
  if (m) { y = m[1]!; mo = m[2]!; d = m[3]! }
  else {
    m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
    if (!m) return null
    mo = m[1]!; d = m[2]!; y = m[3]!
  }
  const iso = `${y}-${pad(mo)}-${pad(d)}`
  const dt = new Date(`${iso}T12:00:00`)
  return !Number.isNaN(dt.getTime()) && dt.getFullYear() === Number(y) && dt.getMonth() === Number(mo) - 1 && dt.getDate() === Number(d) ? iso : null
}
function onDateInput() {
  const iso = parseDate(dateText.value)
  if (iso !== null) { j.scheduledDate = iso; dateError.value = '' }
}
function openPicker() {
  const el = nativePicker.value
  if (!el) return
  try {
    if (typeof el.showPicker === 'function') el.showPicker()
    else { el.focus(); el.click() }
  } catch {
    // Some browsers only allow it from certain elements; focus still lets
    // the native control be used with the keyboard.
    el.focus()
  }
}
function onDatePointerDown() {
  // First tap opens the calendar; a tap into an already-focused field is for
  // placing the cursor so they can type.
  if (document.activeElement !== dateInput.value) openPicker()
}
function onPicked(e: Event) {
  const v = (e.target as HTMLInputElement).value
  if (!v) return
  j.scheduledDate = v
  dateText.value = v
  dateError.value = ''
}
function normalizeDate() {
  const iso = parseDate(dateText.value)
  if (iso === null) { dateError.value = 'Enter a date like 12/31/2026 or 2026-12-31.'; return }
  dateError.value = ''
  j.scheduledDate = iso
  dateText.value = iso
}
const sunday = computed(() => isSunday(j.scheduledDate))
const dateChanged = computed(() => j.scheduledDate !== props.job.scheduledDate || j.arrivalWindow !== props.job.arrivalWindow)

// ---- confirmation email (new jobs with a date)
const hasEmail = computed(() => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(j.customer.email.trim()))
const sendConfirmation = ref(true)
const offerConfirmation = computed(() => props.mode === 'create' && !!j.scheduledDate)

// ---- save
const error = ref('')
const askSunday = ref(false)
function trySave() {
  error.value = ''
  if (dateText.value.trim() && parseDate(dateText.value) === null) { error.value = 'Enter a date like 12/31/2026 or 2026-12-31.'; return }
  if (!j.customer.name.trim()) { error.value = 'Add the customer’s name.'; return }
  if (!j.description.trim() && !j.items.length) { error.value = 'Add a description or at least one line item.'; return }
  if (j.items.some((i) => !i.name.trim())) { error.value = 'Every line item needs a name.'; return }
  if (sunday.value && (props.mode === 'create' || dateChanged.value)) { askSunday.value = true; return }
  save()
}
function save() {
  askSunday.value = false
  j.updatedAt = new Date().toISOString()
  emit('save', structuredClone(toRaw(j)), { sendConfirmation: offerConfirmation.value && hasEmail.value && sendConfirmation.value })
}
function pickAnotherDay() {
  askSunday.value = false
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
      <label class="field"><span>Name</span><input v-model="j.customer.name" class="input" autocapitalize="words" placeholder="Jane Smith"></label>
      <label class="field"><span>Mobile</span><input v-model="j.customer.phone" class="input" type="tel" inputmode="tel" placeholder="469-555-0100"></label>
      <label class="field"><span>Email</span><input v-model="j.customer.email" class="input" type="email" inputmode="email" autocapitalize="off" placeholder="jane@email.com"></label>
      <label class="field"><span>Service address</span><AddressInput v-model="j.serviceAddress" @update:model-value="touchAddr" /></label>
    </div>

    <div class="section-title">Schedule</div>
    <div class="card pad sched">
      <div class="grid2">
        <label class="field"><span>Date</span>
          <span class="date-field">
            <input id="job-date" ref="dateInput" v-model="dateText" class="input" type="text" inputmode="numeric" placeholder="MM/DD/YYYY or YYYY-MM-DD" autocomplete="off" @input="onDateInput" @blur="normalizeDate" @keydown.enter.prevent="normalizeDate" @pointerdown="onDatePointerDown">
            <button type="button" class="date-picker-btn" aria-label="Open calendar" @click="openPicker">
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M7 3v3M17 3v3M4 9h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
            <input ref="nativePicker" class="native-picker" type="date" tabindex="-1" aria-hidden="true" :value="j.scheduledDate" @change="onPicked">
          </span>
        </label>
        <label class="field">
          <span>Assigned to</span>
          <select v-model="assignee" class="input">
            <option value="">Unassigned</option>
            <option v-if="missingAssignee" :value="j.assigneeId">{{ missingAssignee }}</option>
            <option v-for="m in members" :key="m.userId" :value="m.userId">{{ memberLabel(m) }}</option>
          </select>
        </label>
      </div>
      <p v-if="sunday" class="warn-box" role="alert" style="margin:12px 0 0">
        <span aria-hidden="true">⚠️</span>
        <span>{{ dayLabel(j.scheduledDate) }} is a Sunday. True Safe is closed on Sundays.</span>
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
    <div class="card pad">
      <label class="field"><span>Description</span><textarea v-model="j.description" class="input" rows="2" placeholder="Broken spring, door won’t open. Diagnose and repair." /></label>
    </div>
    <div style="margin-top:10px"><LineItemsEditor v-model="j.items" /></div>

    <label v-if="offerConfirmation" class="confirm-row card pad" :class="{ off: !hasEmail }">
      <input type="checkbox" :checked="hasEmail && sendConfirmation" :disabled="!hasEmail" @change="sendConfirmation = ($event.target as HTMLInputElement).checked">
      <span>
        <strong>Send confirmation email</strong>
        <span class="muted sub">{{ hasEmail ? `Date, arrival window and address to ${j.customer.email.trim()}` : 'Add the customer’s email to send one' }}</span>
      </span>
    </label>

    <p v-if="dateError" class="err" role="alert">{{ dateError }}</p>
    <p v-if="error" class="err" role="alert">{{ error }}</p>
    <div class="form-foot">
      <span class="muted">Total <strong class="tabular" style="color:var(--ink)">{{ money(jobTotal(j)) }}</strong></span>
      <span class="spacer" />
      <button type="button" class="btn" @click="emit('cancel')">Cancel</button>
      <button type="button" class="btn primary big-btn" @click="trySave">{{ mode === 'create' ? 'Create job' : 'Save' }}</button>
    </div>

    <div v-if="askSunday" class="sheet-backdrop" @click.self="askSunday = false">
      <div class="sheet sunday" role="alertdialog" aria-labelledby="sunday-h">
        <div class="grab" />
        <h2 id="sunday-h">True Safe is closed Sundays</h2>
        <p>{{ dayLabel(j.scheduledDate) }} is a Sunday. Schedule this job on a Sunday anyway?</p>
        <button type="button" class="btn primary block big-btn" @click="pickAnotherDay">Pick another day</button>
        <button type="button" class="btn block" style="margin-top:8px" @click="save">Schedule on Sunday anyway</button>
      </div>
    </div>
    <CustomerPicker v-if="picking" @pick="chooseCustomer" @new="newCustomer" @close="picking = false" />
  </div>
</template>

<style scoped>
.pad { padding: var(--space-4); }
.date-field { position: relative; display: block; }
.date-field .input { padding-right: 52px; }
.date-picker-btn { position: absolute; right: 2px; top: 2px; width: 44px; height: 44px; display: grid; place-items: center; border: 0; border-radius: var(--radius-md); background: transparent; color: var(--color-secondary); }
.date-picker-btn:active { background: var(--color-secondary-container); }
.native-picker { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
select.input { appearance: auto; }
.confirm-row { display: flex; gap: 12px; align-items: flex-start; margin-top: 18px; cursor: pointer; }
.confirm-row input { width: 22px; height: 22px; margin-top: 2px; flex: 0 0 22px; accent-color: var(--green); }
.confirm-row .sub { display: block; font-size: var(--text-md); margin-top: 2px; }
.confirm-row.off { opacity: .6; }
.err { color: var(--red); font-weight: 600; margin: 14px 4px 0; }
.form-foot { display: flex; align-items: center; gap: 10px; margin-top: 22px; }
.big-btn { min-height: 54px; font-size: var(--text-lg); padding: 0 24px; border-radius: var(--radius-lg); }
.sunday h2 { font-size: var(--text-2xl); margin: 4px 0 8px; }
.sunday p { margin: 0 0 18px; font-size: var(--text-body); color: var(--ink-2); }
</style>
