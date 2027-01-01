<script setup lang="ts">
import { confirmationMessage } from '~/composables/useJobs'
import { readNotificationSettings } from '../../../shared/utils/customerNotifications'
import { canSendScheduleConfirmation } from '~/utils/scheduleSheet'
// New job: from a quote (?quote=<id>), for a saved customer (?customer=<id>),
// or blank (service calls and diagnostics). A quote fills in the customer,
// address, the chosen option's line items and its total.
import type { Job, Quote } from '~/utils/types'
import { pickDetails } from '~/utils/customers'
import { money, optionTotal } from '~/utils/helpers'
import { pickerEmptyCopy } from '~/utils/emptyState'
import { withSaveLock } from '~/utils/saveLock'

definePageMeta({ layout: false })
const route = useRoute()
const router = useRouter()
const { state, blankJob, jobFromQuote, jobForQuote, quoteOptionFor, jobableQuotes, addJob } = useStore()
const { sendConfirmation } = useJobs()
const toast = useAppToast()

const quote = computed(() => state.quotes.find((q) => q.id === route.query.quote && (q.approval || q.status === 'approved')))
// A quote that already has a job opens that job instead of making a second one.
const existing = computed(() => quote.value ? jobForQuote(quote.value.id) : undefined)
if (existing.value) await navigateTo(`/jobs/${existing.value.id}`, { replace: true })

// Approved by phone or in person without signing, with several options:
// ask which one before filling the job in.
const optionId = ref<string | undefined>(quote.value ? quoteOptionFor(quote.value) : undefined)
const needsOption = computed(() => !!quote.value && !optionId.value)

const draft = computed<Job>(() => {
  if (quote.value && optionId.value) return jobFromQuote(quote.value, optionId.value)
  const j = blankJob()
  const c = state.customers.find((x) => x.id === route.query.customer)
  if (c) { j.customerId = c.id; j.customer = pickDetails(c); j.serviceAddress = c.address }
  return j
})

// ---- pick a quote
const pickingQuote = ref(false)
const search = ref('')
const quotes = computed(() => {
  const s = search.value.trim().toLowerCase()
  return jobableQuotes().filter((q) => !jobForQuote(q.id) && (!s || [q.customer.name, q.title, String(q.number)].some((x) => x.toLowerCase().includes(s))))
})
const jobableCount = computed(() => jobableQuotes().filter((q) => !jobForQuote(q.id)).length)
const quotePickerEmpty = computed(() => pickerEmptyCopy({
  kind: 'quotes',
  total: jobableCount.value,
  query: search.value,
}))
const quoteTotal = (q: Quote) => {
  if (q.approval) return money(q.approval.total)
  const t = q.options.map(optionTotal)
  if (!t.length) return '-'
  const lo = Math.min(...t), hi = Math.max(...t)
  return lo === hi ? money(lo) : `${money(lo)}–${money(hi)}`
}
function useQuote(q: Quote) {
  pickingQuote.value = false
  const has = jobForQuote(q.id)
  if (has) { router.replace(`/jobs/${has.id}`); return }
  optionId.value = quoteOptionFor(q)
  router.replace({ query: { quote: q.id } })
}
function clearQuote() {
  optionId.value = undefined
  router.replace({ query: {} })
}

const saving = ref(false)
async function save(j: Job, opts: { sendConfirmation: boolean }) {
  await withSaveLock(saving, async () => {
    const added = addJob(j)
    // A job made from a quote means they said yes.
    if (quote.value && quote.value.status !== 'approved') quote.value.status = 'approved'
    await router.replace(`/jobs/${added.id}`)
    const auto = !!added.scheduledDate && readNotificationSettings(state.settings).notifyJobBooked && canSendScheduleConfirmation(added.customer.email)
    if (!opts.sendConfirmation && !auto) { toast.show('Job created'); return }
    try {
      const result = await sendConfirmation(added.id)
      toast.show(`Job created · ${confirmationMessage(result)}`)
    } catch (e) {
      toast.show(`Job created. Confirmation not sent: ${(e as Error).message}`)
    }
  })
}
</script>

<template>
  <div>
    <header class="topbar">
      <div class="side"><button class="btn ghost sm" style="padding-left:4px" @click="router.back()">‹ Back</button></div>
      <h1>{{ quote ? `Job from quote #${quote.number}` : 'New job' }}</h1>
      <div class="side end" />
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px + var(--syncchip-h, 0px))">
      <!-- Which quote (if any) this job is for -->
      <div class="section-title">From a quote</div>
      <div class="list">
        <div v-if="quote" class="list-row" data-testid="linked-quote">
          <span class="grow">
            <strong>Quote #{{ quote.number }} · {{ quote.customer.name || 'No name' }}</strong>
            <div class="sub">{{ quote.title }} · {{ quoteTotal(quote) }}</div>
          </span>
          <button class="btn ghost sm" @click="clearQuote">Remove</button>
        </div>
        <button v-else class="list-row" @click="pickingQuote = true">
          <span class="grow"><strong style="color:var(--blue)">Choose a quote</strong><div class="sub">Fills in the customer, address, items and total</div></span>
          <span class="chev">›</span>
        </button>
      </div>

      <template v-if="needsOption && quote">
        <div class="section-title">Which option did they choose?</div>
        <div class="list">
          <button v-for="o in quote.options" :key="o.id" class="list-row" @click="optionId = o.id">
            <span class="grow"><strong>{{ [o.tier, o.name].filter(Boolean).join(' · ') }}</strong><div v-if="o.warranty" class="sub">{{ o.warranty }}</div></span>
            <span class="tabular" style="font-weight:700">{{ money(optionTotal(o)) }}</span>
          </button>
        </div>
      </template>
      <JobForm v-else :key="`${quote?.id ?? 'none'}:${optionId ?? ''}`" :job="draft" mode="create" @save="save" @cancel="router.back()" />
    </div>

    <div v-if="pickingQuote" class="sheet-backdrop" @click.self="pickingQuote = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Choose a quote</h2><button class="btn ghost sm" @click="pickingQuote = false">Cancel</button></div>
        <input v-model="search" class="input" type="search" placeholder="Search name or quote #" style="margin-bottom:10px">
        <div class="list">
          <button v-for="q in quotes" :key="q.id" class="list-row" @click="useQuote(q)">
            <span class="grow"><strong>#{{ q.number }} · {{ q.customer.name || 'No name' }}</strong><div class="sub">{{ q.title }}</div></span>
            <span style="text-align:right">
              <div class="tabular" style="font-weight:700;font-size:15px">{{ quoteTotal(q) }}</div>
              <span class="chip" :class="q.status" style="margin-top:4px">{{ q.status }}</span>
            </span>
          </button>
          <EmptyState v-if="!quotes.length" compact :icon="quotePickerEmpty.icon" :title="quotePickerEmpty.title">
            {{ quotePickerEmpty.body }}
            <template v-if="quotePickerEmpty.action" #action>
              <UButton
                v-if="quotePickerEmpty.action.to"
                :to="quotePickerEmpty.action.to"
                size="xl"
              >{{ quotePickerEmpty.action.label }}</UButton>
              <UButton
                v-else
                size="xl"
                color="neutral"
                variant="outline"
                @click="search = ''"
              >{{ quotePickerEmpty.action.label }}</UButton>
            </template>
          </EmptyState>
        </div>
      </div>
    </div>
  </div>
</template>
