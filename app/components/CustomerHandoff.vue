<script setup lang="ts">
import {
  ADD_TO_CALENDAR_LABEL,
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

function addToCalendar() {
  const ics = appointmentIcs(eventInput.value)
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
</script>

<template>
  <section class="handoff" :class="{ compact }" data-testid="customer-handoff">
    <div class="choice">
      <div class="choice-name" data-testid="handoff-option">{{ state.option }}</div>
      <div class="choice-total tabular" data-testid="handoff-total">{{ state.totalLabel }}</div>
      <p v-if="state.deposit" class="deposit" data-testid="handoff-deposit">{{ state.deposit }}</p>
    </div>

    <a
      v-if="state.showPayDeposit && state.payPath"
      class="btn green pay"
      :href="state.payPath"
      data-testid="pay-deposit"
    >{{ PAY_DEPOSIT_LABEL }}</a>
    <p v-else-if="state.depositDue" class="note" data-testid="deposit-call">
      Deposit still due.
      <a v-if="tel" :href="tel">Call {{ phone }}</a>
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
        <div class="row-btn">
          <span class="ico"><UIcon name="i-lucide-calendar-plus" class="size-5" /></span>
          <span>
            <button type="button" class="text-btn" data-testid="add-to-calendar" @click="addToCalendar">{{ ADD_TO_CALENDAR_LABEL }}</button>
            <a v-if="googleHref" class="sub" :href="googleHref" target="_blank" rel="noopener noreferrer" data-testid="google-calendar">{{ GOOGLE_CALENDAR_LABEL }}</a>
          </span>
        </div>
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
        <a v-if="tel" :href="tel">{{ phone }}</a>
      </p>
    </div>

    <p v-else class="next" data-testid="handoff-next">{{ state.next }}</p>
  </section>
</template>

<style scoped>
.handoff { display: grid; gap: 14px; text-align: left; width: 100%; }
.handoff.compact { text-align: center; }
.handoff.compact .when, .handoff.compact .choice-name, .handoff.compact .choice-total { text-align: center; }
.handoff.compact .pill { justify-self: center; }
.choice-name { font-size: var(--qm-text-xl); font-weight: 800; overflow-wrap: anywhere; }
.choice-total { margin-top: 4px; font-size: clamp(28px, 7vw, 36px); font-weight: 800; letter-spacing: -.03em; font-variant-numeric: tabular-nums; }
.deposit, .note, .next { margin: 0; color: var(--ink-2); font-size: var(--text-body); }
.next { font-weight: 700; color: var(--ink); }
.pay { min-height: 52px; width: 100%; justify-content: center; font-size: var(--qm-text-lg); font-weight: 800; border-radius: var(--qm-radius-lg); }
.appt { display: grid; gap: 12px; padding: 16px; border: 1px solid var(--line); border-radius: var(--qm-radius-lg); background: var(--color-surface); }
.pill {
  display: inline-flex; align-items: center; gap: 6px; justify-self: start;
  min-height: 32px; padding: 4px 12px; border-radius: var(--radius-full);
  background: var(--green-soft); color: var(--green); font-weight: 800; font-size: var(--text-md);
}
.handoff.compact .pill { justify-self: center; }
.when { margin: 0; font-size: clamp(26px, 6vw, 34px); font-weight: 800; letter-spacing: -.03em; line-height: 1.15; }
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
.row-btn strong, .text-btn { display: block; font-size: var(--text-body); font-weight: 800; }
.text-btn { min-height: 44px; padding: 0; border: 0; background: none; color: inherit; text-align: left; cursor: pointer; }
.sub { display: block; margin-top: 2px; color: var(--ink-2); font-size: var(--text-md); font-weight: 600; }
a.sub { color: var(--blue); }
.note a, .deposit-call a { color: var(--blue); font-weight: 700; }
</style>
