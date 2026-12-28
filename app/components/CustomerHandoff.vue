<script setup lang="ts">
import {
  ADD_TO_CALENDAR_LABEL,
  APPLE_OUTLOOK_CALENDAR_LABEL,
  appointmentIcs,
  GETTING_THERE_LABEL,
  GOOGLE_CALENDAR_LABEL,
  googleCalendarUrl,
  PAY_DEPOSIT_LABEL,
  type CustomerConfirmation,
} from '~/utils/customerHandoff'
import { navigateUrl } from '~/utils/myDay'
import { callUrl } from '~/utils/phone'

const props = defineProps<{
  state: CustomerConfirmation
  businessName: string
  phone?: string
  date?: string
  compact?: boolean
  /** Present / in-person: the customer is with the tech, so skip "call us to pay". */
  inPerson?: boolean
}>()

const tel = computed(() => callUrl(props.phone ?? ''))
const maps = computed(() => navigateUrl(props.state.address || ''))
const eventInput = computed(() => ({
  title: `${props.businessName || 'Service'} visit`,
  date: props.date || '',
  window: props.state.windowLabel || '',
  location: props.state.address || '',
  description: props.state.windowLabel
    ? `Arrival window ${props.state.windowLabel}`
    : 'Service visit',
}))
const googleHref = computed(() => props.state.scheduled ? googleCalendarUrl(eventInput.value) : '')
const calendarOpen = ref(false)
const calendarBtn = ref<HTMLButtonElement | null>(null)
const calendarSheet = ref<HTMLElement | null>(null)
const showDepositCall = computed(() => props.state.depositDue && !props.state.showPayDeposit && !props.inPerson)

function openCalendar() {
  calendarOpen.value = true
  nextTick(() => calendarSheet.value?.querySelector<HTMLElement>('[data-testid="calendar-ics"]')?.focus())
}

function closeCalendar() {
  if (!calendarOpen.value) return
  calendarOpen.value = false
  nextTick(() => calendarBtn.value?.focus())
}

function onCalendarKey(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  e.preventDefault()
  e.stopImmediatePropagation()
  closeCalendar()
}

function addToCalendar() {
  const ics = appointmentIcs(eventInput.value)
  closeCalendar()
  if (!ics || typeof document === 'undefined') return
  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'appointment.ics'
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

watch(calendarOpen, (open) => {
  if (typeof document === 'undefined') return
  if (open) document.addEventListener('keydown', onCalendarKey, true)
  else document.removeEventListener('keydown', onCalendarKey, true)
})

onBeforeUnmount(() => {
  if (typeof document !== 'undefined') document.removeEventListener('keydown', onCalendarKey, true)
})
</script>

<template>
  <section class="handoff" :class="{ compact }" data-testid="customer-handoff">
    <div class="choice summary-card">
      <div class="sum-row">
        <span class="sum-k">Option</span>
        <div class="choice-name" data-testid="handoff-option">{{ state.option }}</div>
      </div>
      <div class="sum-row">
        <span class="sum-k">Total</span>
        <div class="choice-total tabular" data-testid="handoff-total">{{ state.totalLabel }}</div>
      </div>
      <div class="sum-row">
        <span class="sum-k">Next step</span>
        <p v-if="state.scheduled" class="next" data-testid="handoff-next">{{ state.confirmedLabel }} · {{ state.dateLabel }}</p>
        <p v-else class="next" data-testid="handoff-next">{{ state.next }}</p>
      </div>
      <p v-if="state.addOnNote" class="addons-note" data-testid="handoff-addons">{{ state.addOnNote }}</p>
      <p v-if="state.deposit" class="deposit" data-testid="handoff-deposit">{{ state.deposit }}</p>
    </div>

    <a
      v-if="state.showPayDeposit && state.payPath"
      class="btn green pay"
      :href="state.payPath"
      data-testid="pay-deposit"
    >{{ PAY_DEPOSIT_LABEL }}</a>
    <p v-else-if="showDepositCall" class="note" data-testid="deposit-call">
      Deposit still due.
      <a v-if="tel" class="phone" :href="tel">Call {{ phone }}</a>
      <template v-else>Call us to pay it.</template>
    </p>

    <div v-if="state.scheduled" class="appt" data-testid="confirmed-appointment">
      <span class="pill" data-testid="confirmed-pill">
        <UIcon name="i-lucide-check" class="size-4" />
        {{ state.confirmedLabel }}
      </span>
      <p class="when" data-testid="confirmed-when">
        {{ state.dateLabel }}<template v-if="state.windowLabel"><br>{{ state.windowLabel }}</template>
      </p>
      <div class="actions">
        <button
          ref="calendarBtn"
          type="button"
          class="row-btn"
          data-testid="add-to-calendar"
          aria-haspopup="dialog"
          :aria-expanded="calendarOpen ? 'true' : 'false'"
          @click="openCalendar"
        >
          <span class="ico"><UIcon name="i-lucide-calendar-plus" class="size-5" /></span>
          <span>
            <strong>{{ ADD_TO_CALENDAR_LABEL }}</strong>
          </span>
        </button>
        <a v-if="state.address" class="row-btn" :href="maps || undefined" target="_blank" rel="noopener noreferrer" data-testid="getting-there">
          <span class="ico"><UIcon name="i-lucide-map-pin" class="size-5" /></span>
          <span>
            <strong>{{ GETTING_THERE_LABEL }}</strong>
            <span class="sub">{{ state.address }}</span>
          </span>
        </a>
      </div>
      <p v-if="state.rescheduleHint" class="note">
        {{ state.rescheduleHint }}
        <a v-if="tel" class="phone" :href="tel">{{ phone }}</a>
      </p>
    </div>
  </section>

  <Teleport to="body">
    <div
      v-if="calendarOpen"
      class="sheet-backdrop calendar-backdrop"
      data-testid="calendar-sheet"
      @click.self="closeCalendar"
    >
      <div
        ref="calendarSheet"
        class="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="calendar-sheet-title"
      >
        <div class="grab" />
        <div class="sheet-head">
          <h2 id="calendar-sheet-title">{{ ADD_TO_CALENDAR_LABEL }}</h2>
          <button type="button" class="btn ghost sm" @click="closeCalendar">Cancel</button>
        </div>
        <button type="button" class="cal-choice" data-testid="calendar-ics" @click="addToCalendar">
          {{ APPLE_OUTLOOK_CALENDAR_LABEL }}
        </button>
        <a
          v-if="googleHref"
          class="cal-choice"
          :href="googleHref"
          target="_blank"
          rel="noopener noreferrer"
          data-testid="google-calendar"
          @click="closeCalendar"
        >{{ GOOGLE_CALENDAR_LABEL }}</a>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.handoff { display: grid; gap: 14px; text-align: left; width: 100%; }
.handoff.compact { text-align: center; }
.handoff.compact .when, .handoff.compact .choice-name, .handoff.compact .choice-total, .handoff.compact .addons-note, .handoff.compact .next { text-align: center; }
.handoff.compact .pill { justify-self: center; }
.summary-card {
  display: grid; gap: 0; width: 100%; max-width: none;
  background: var(--sf-surface, var(--color-surface));
  border-radius: 16px;
  box-shadow: var(--sf-panel-edge, 0 0 0 1px var(--line));
  overflow: hidden;
}
.handoff.compact .summary-card { margin-inline: auto; max-width: 720px; }
.sum-row {
  display: grid; gap: 2px; padding: 14px 16px;
  border-top: 1px solid var(--sf-border, var(--line));
}
.sum-row:first-child { border-top: 0; }
.sum-k {
  font-size: 11px; font-weight: 600; letter-spacing: var(--tracking-caps, .08em);
  text-transform: uppercase; color: var(--sf-ink-3, var(--ink-3));
}
.choice-name { font-size: var(--qm-text-xl); font-weight: 700; overflow-wrap: anywhere; letter-spacing: var(--tracking-display, -.03em); }
.choice-total { margin-top: 0; font-size: clamp(28px, 7vw, 36px); font-weight: 700; letter-spacing: var(--tracking-display, -.03em); font-variant-numeric: tabular-nums; }
.addons-note, .deposit, .note, .next { margin: 0; color: var(--ink-2); font-size: var(--text-body); }
.addons-note, .deposit { padding: 0 16px 14px; }
.next { font-weight: 600; color: var(--ink); }
.pay {
  min-height: 52px; width: 100%; max-width: 320px; justify-content: center;
  font-size: var(--qm-text-lg); font-weight: 800; border-radius: var(--qm-radius-lg);
}
.handoff.compact .pay { justify-self: center; }
.appt { display: grid; gap: 12px; padding: 16px; border: 1px solid var(--line); border-radius: var(--qm-radius-lg); background: var(--color-surface); }
.pill {
  display: inline-flex; align-items: center; gap: 6px; justify-self: start;
  min-height: 32px; padding: 4px 12px; border-radius: var(--radius-full);
  background: var(--green-soft); color: var(--green); font-weight: 800; font-size: var(--text-md);
}
.handoff.compact .pill { justify-self: center; }
.when {
  margin: 0; font-size: clamp(26px, 6vw, 34px); font-weight: 800; letter-spacing: -.03em;
  line-height: 1.15; text-wrap: balance;
}
.actions { display: grid; }
.row-btn {
  display: flex; align-items: flex-start; gap: 12px; width: 100%;
  min-height: 56px; padding: 12px 0; border: 0; border-top: 1px solid var(--line-2);
  background: none; color: inherit; text-align: left; text-decoration: none; cursor: pointer;
}
.ico {
  flex: 0 0 40px; width: 40px; height: 40px; border-radius: 50%;
  display: grid; place-items: center; background: var(--bg); color: var(--navy);
}
.row-btn strong { display: block; font-size: var(--text-body); font-weight: 800; }
.sub { display: block; margin-top: 2px; color: var(--ink-2); font-size: var(--text-md); font-weight: 600; }
.note a, .deposit-call a { color: var(--blue); font-weight: 700; }
.phone {
  display: inline-flex; align-items: center; min-height: 44px; padding: 8px 0;
  white-space: nowrap;
}
@media (max-width: 360px) {
  .choice-name, .next, .when { overflow-wrap: anywhere; }
  .sum-row { padding: 12px 14px; }
}
.calendar-backdrop { z-index: 80; }
.cal-choice {
  display: flex; align-items: center; width: 100%; min-height: 52px; margin-top: 8px;
  padding: 12px 16px; border: 1px solid var(--line); border-radius: var(--qm-radius-lg);
  background: var(--bg); color: inherit; font-size: var(--text-body); font-weight: 800;
  text-align: left; text-decoration: none; cursor: pointer;
}
</style>
