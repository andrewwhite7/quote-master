<script setup lang="ts">
// Schedule (or reschedule) a job without leaving the page. Works on a copy:
// nothing changes until "Save". Same date rules as JobForm, plus a required
// date. The closed-day warning stays mounted (v-show) and its text is painted
// onto the existing node so the iPhone picker is not dismissed. A tech can
// save only what tech_upsert_job already allows.
// confirmAfterSave hides the in-sheet checkbox. The job page then offers
// "Send confirmation email" after the save. Present keeps the checkbox.
import type { Job } from '~/utils/types'
import { ARRIVAL_WINDOWS, closedDaysOf, dayLabel, isClosedDay, weekdayName } from '~/utils/jobs'
import { memberLabel } from '~/composables/useTeam'
import { formatJobAssignees, jobAssigneeIds, jobAssigneeNames, writeJobAssignees } from '~/utils/jobAssignees'
import {
  canSendScheduleConfirmation,
  closedDayHeading,
  closedDayNote,
  scheduleAssigneeChoices,
  scheduleAssigneeProblem,
  scheduleDateProblem,
  scheduleNeedsClosedConfirm,
  scheduleSendsConfirmation,
} from '~/utils/scheduleSheet'

const props = defineProps<{ job: Job, confirmAfterSave?: boolean }>()
const emit = defineEmits<{ close: [], saved: [job: Job, opts: { sendConfirmation: boolean }] }>()

const date = ref(props.job.scheduledDate)
const win = ref(props.job.arrivalWindow)
const assigneeIds = ref<string[]>(jobAssigneeIds(props.job))
const { members, refresh } = useTeam()
const { state } = useStore()
const { session } = useSession()
onMounted(() => { refresh(); paintClosedNote() })

const role = computed(() => session.member?.role)
const userId = computed(() => session.member?.userId ?? '')
const crewLocked = computed(() => role.value === 'tech')
const crewLabel = computed(() => formatJobAssignees(props.job))
const assigneeChoices = computed(() => scheduleAssigneeChoices(members.value, role.value, userId.value))

const dateInvalid = ref(false)
const dateField = ref<{ commit: () => boolean }>()
const closedDays = computed(() => closedDaysOf(state.settings))
const closedDay = computed(() => isClosedDay(date.value, closedDays.value))
const dayName = computed(() => weekdayName(date.value))
const heading = computed(() => closedDayHeading(date.value, state.settings.businessName ?? ''))
const note = computed(() => closedDayNote(date.value, state.settings.businessName ?? ''))
// Stay mounted (v-show). Writing the sentence onto the node this span already
// has avoids a text-node swap, which closes the iPhone date picker.
const closedText = ref<HTMLElement>()
function paintClosedNote() {
  if (!closedDay.value) return
  const node = closedText.value?.firstChild
  if (!node) return
  if (node.nodeValue !== note.value) node.nodeValue = note.value
}
watch(() => (closedDay.value ? `${date.value}|${note.value}` : ''), paintClosedNote, { flush: 'post' })

const missingAssignees = computed(() => {
  const ids = jobAssigneeIds(props.job)
  const names = jobAssigneeNames(props.job)
  return ids.flatMap((id, i) => {
    if (members.value.some((m) => m.userId === id)) return []
    if (scheduleAssigneeProblem(role.value, userId.value, props.job, id)) return []
    return [{ userId: id, name: names[i] || 'Former team member' }]
  })
})

const hasEmail = computed(() => canSendScheduleConfirmation(props.job.customer.email))
const sendConfirmation = ref(false)
const needsClosedConfirm = computed(() => scheduleNeedsClosedConfirm({
  date: date.value,
  window: win.value,
  originalDate: props.job.scheduledDate,
  originalWindow: props.job.arrivalWindow,
  closedDays: closedDays.value,
}))

const error = ref('')
const askClosedDay = ref(false)
function trySave() {
  error.value = ''
  const committed = !dateField.value || dateField.value.commit()
  const dateProblem = scheduleDateProblem(committed, dateInvalid.value, date.value)
  if (dateProblem) { error.value = dateProblem; return }
  if (needsClosedConfirm.value) { askClosedDay.value = true; return }
  save()
}
function save() {
  askClosedDay.value = false
  const nextIds = crewLocked.value ? jobAssigneeIds(props.job) : assigneeIds.value
  const assigneeProblem = scheduleAssigneeProblem(role.value, userId.value, props.job, nextIds)
  if (assigneeProblem) { error.value = assigneeProblem; return }
  const prevIds = jobAssigneeIds(props.job)
  const prevNames = jobAssigneeNames(props.job)
  const names = nextIds.map((id) => {
    const m = assigneeChoices.value.find((x) => x.userId === id) ?? members.value.find((x) => x.userId === id)
    if (m) return memberLabel(m)
    const i = prevIds.indexOf(id)
    return i >= 0 ? (prevNames[i] || 'Former team member') : ''
  })
  const next: Job = writeJobAssignees({
    ...props.job,
    scheduledDate: date.value,
    arrivalWindow: win.value.trim(),
    updatedAt: new Date().toISOString(),
  }, nextIds, names)
  emit('saved', next, { sendConfirmation: scheduleSendsConfirmation(props.job.customer.email, sendConfirmation.value, !props.confirmAfterSave) })
}
function pickAnotherDay() {
  askClosedDay.value = false
  nextTick(() => document.querySelector<HTMLInputElement>('#sched-date')?.focus())
}
</script>

<template>
  <Teleport to="body">
  <div class="sheet-backdrop" @click.self="emit('close')">
    <div class="sheet sched-sheet" role="dialog" aria-labelledby="sched-h" data-testid="schedule-sheet">
      <div class="grab" />
      <div class="sheet-head"><h2 id="sched-h">{{ job.scheduledDate ? 'Reschedule job' : 'Schedule job' }}</h2><UButton variant="ghost" class="min-h-[44px]" @click="emit('close')">Cancel</UButton></div>
      <label class="field"><span>Date</span><DateField id="sched-date" ref="dateField" us v-model="date" @invalid="dateInvalid = $event" /></label>
      <!-- v-show: mounting a node while the date changes closes the iPhone picker (see JobForm). -->
      <p v-show="closedDay" class="warn-box" role="alert" style="margin:12px 0 0"><span aria-hidden="true">⚠️</span><span ref="closedText" data-testid="sched-closed">Closed</span></p>
      <div class="field" style="margin-top:14px">
        <span>Arrival window</span>
        <div class="pills" role="group" aria-label="Arrival window presets">
          <button v-for="w in ARRIVAL_WINDOWS" :key="w" type="button" :class="{ on: win === w }" style="text-transform:none" @click="win = win === w ? '' : w">{{ w }}</button>
        </div>
        <input v-model="win" class="input" style="margin-top:8px" placeholder="Or type one, e.g. 1–3 PM" aria-label="Arrival window">
      </div>
      <div class="field" style="margin-top:14px">
        <span>Assigned to</span>
        <p v-if="crewLocked" class="crew-read" data-testid="assignee-readonly">{{ crewLabel }}</p>
        <AssigneePicker v-else v-model="assigneeIds" :members="assigneeChoices" :extras="missingAssignees" />
      </div>
      <label v-if="!confirmAfterSave" class="confirm-row" :class="{ off: !hasEmail }">
        <input v-model="sendConfirmation" type="checkbox" :disabled="!hasEmail" data-testid="sched-confirm">
        <span><strong>Send confirmation email</strong><span class="muted sub">{{ hasEmail ? `Date, arrival window and address to ${job.customer.email.trim()}` : 'Add the customer’s email to send one' }}</span></span>
      </label>
      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <UButton block size="xl" class="save" data-testid="sched-save" @click="trySave">Save</UButton>
    </div>

    <div v-if="askClosedDay" class="sheet-backdrop" @click.self="askClosedDay = false">
      <div class="sheet" role="alertdialog" aria-labelledby="sched-closed-h">
        <div class="grab" />
        <h2 id="sched-closed-h" style="font-size:21px;margin:4px 0 8px">{{ heading }}</h2>
        <p style="margin:0 0 16px;color:var(--ink-2)">{{ dayLabel(date) }} is a {{ dayName }}. Schedule this job on a {{ dayName }} anyway?</p>
        <UButton block size="xl" class="save" @click="pickAnotherDay">Pick another day</UButton>
        <UButton block size="xl" variant="soft" color="neutral" class="save" style="margin-top:8px" data-testid="sched-anyway" @click="save">Schedule on {{ dayName }} anyway</UButton>
      </div>
    </div>
  </div>
  </Teleport>
</template>

<style scoped>
/* 375px: nothing may push past the sheet's padding (the field, pills row and select all stay inside it). */
.sched-sheet { max-height: 92dvh; overflow-y: auto; min-width: 0; box-sizing: border-box; }
.sched-sheet :deep(.field), .sched-sheet :deep(.date-field), .sched-sheet :deep(.input), .sched-sheet select.input { min-width: 0; max-width: 100%; box-sizing: border-box; }
.sched-sheet :deep(.date-field .input) { width: 100%; }
.sched-sheet :deep(.date-field) { margin: 0; width: 100%; }
.sched-sheet .pills { flex-wrap: wrap; overflow: visible; }
.sched-sheet .confirm-row > span { min-width: 0; overflow-wrap: anywhere; }
select.input { appearance: auto; }
.confirm-row { display: flex; gap: 12px; align-items: flex-start; margin-top: 16px; cursor: pointer; min-height: 44px; }
.confirm-row input { width: 22px; height: 22px; margin-top: 2px; flex: 0 0 22px; accent-color: var(--green); }
.confirm-row .sub { display: block; font-size: var(--text-md); margin-top: 2px; }
.confirm-row.off { opacity: .6; }
.crew-read { margin: 6px 0 0; font-weight: 600; overflow-wrap: anywhere; }
.err { color: var(--red); font-weight: 600; margin: 14px 4px 0; }
.save { min-height: 54px; margin-top: 16px; }
</style>
