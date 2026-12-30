<script setup lang="ts">
import type { StripePaymentElement, StripeCheckoutLoadActionsSuccess } from '@stripe/stripe-js'
import { App as CapApp } from '@capacitor/app'
import { money } from '~/utils/helpers'
import { declineReason, recordCardDecline } from '~/utils/invoiceTimeline'
import { tapToPayOffered } from '~/utils/tapToPay'
import { isNativeApp } from '~/utils/nativeApp'
import { chargeAmountProblem, friendlyChargeError, isChargeFetchFailure } from '~/utils/chargeAmount'

interface Summary {
  number: number
  status: 'partial' | 'unpaid' | 'paid'
  balance: number
  due: number
  previous: string | null
  state: 'ready' | 'created' | 'open' | 'pending' | 'paid' | 'duplicate' | 'changed' | 'stripe_not_connected'
  key?: string
  stripeAccount?: string
  secret?: string
  amount?: number
  needsEmail?: boolean
}

const route = useRoute()
const router = useRouter()
const api = useApi()
const { session, can } = useSession()
const { sync, state } = useStore()
const invoiceId = String(route.query.invoice || '')
const jobId = String(route.query.job || '')
const orgId = session.member?.orgId
const back = invoiceId ? `/invoices/${invoiceId}` : `/jobs/${jobId}`
const storageKey = `charge:${orgId}:${back}`
const info = ref<Summary>()
const phase = ref<'loading' | 'choose' | 'entry' | 'processing' | 'checking' | 'resume' | 'success' | 'error' | 'duplicate' | 'unavailable' | 'tapping'>('loading')
const tap = useTapToPay()
const tapIntent = ref('')
const tapStorageKey = `tap:${orgId}:${back}`
const message = ref('')
const amount = ref<number>()
const email = ref('')
const online = ref(true)
const host = ref<HTMLElement>()
const opening = ref(false)
let element: StripePaymentElement | undefined
let actions: StripeCheckoutLoadActionsSuccess | undefined
let timer: ReturnType<typeof setTimeout>
let stopped = false
let attempt = ''
let resumeHandle: { remove: () => Promise<void> } | undefined
const request = (action: string, extra = {}) => api<Summary>('/api/invoices/charge', 'POST', { orgId, invoiceId, jobId, attempt, action, ...extra })
const busy = computed(() => ['loading', 'processing', 'checking', 'tapping'].includes(phase.value))
const statusText = computed(() => opening.value ? 'Opening secure card form…' : phase.value === 'tapping' ? 'Hold the card or phone near the top of this iPhone.' : phase.value === 'checking' ? 'Still confirming with Stripe. Checking automatically. Do not charge again.' : 'Checking invoice…')
const chargeKind = computed(() => amount.value === info.value?.balance ? 'balance' : amount.value === info.value?.due ? 'deposit' : 'custom')
const amountProblem = computed(() => info.value ? chargeAmountProblem(amount.value, info.value.balance) : '')
const valid = computed(() => !!info.value && !amountProblem.value)
function showChargeError(error: unknown) {
  const text = (error as Error).message || ''
  if (!online.value || isChargeFetchFailure(text)) online.value = false
  message.value = friendlyChargeError(text, online.value)
}

function remember(id: string) {
  attempt = id
  try {
    if (id) sessionStorage.setItem(storageKey, id)
    else sessionStorage.removeItem(storageKey)
  } catch { /* Server also tracks the open session. */ }
}

function later() {
  opening.value = false
  phase.value = 'checking'
  clearTimeout(timer)
  if (!stopped) timer = setTimeout(() => check(), 3000)
}

function checkoutFailed(reason: string, error?: unknown) {
  const { message: detail, code } = (error ?? {}) as { message?: string, code?: string }
  message.value = [reason, detail || (typeof error === 'string' ? error : ''), code && `(${code})`].filter(Boolean).join(' ')
  phase.value = 'resume'
}

async function check(mount = false, cancel = false) {
  if (stopped) return
  clearTimeout(timer)
  opening.value = mount
  phase.value = attempt ? 'checking' : 'loading'
  let result: Summary
  try {
    result = await request(cancel ? 'cancel' : 'status')
  } catch (e) {
    if (attempt || info.value?.state === 'pending') return later()
    phase.value = 'error'
    showChargeError(e)
    return
  }
  if (stopped) return
  if (typeof navigator !== 'undefined') online.value = navigator.onLine
  info.value = result
  if (result.state === 'pending') {
    message.value = ''
    remember(result.previous!)
    return later()
  }
  if (result.state === 'stripe_not_connected') {
    message.value = ''
    remember('')
    phase.value = 'unavailable'
    return
  }
  if (result.state === 'paid' || result.state === 'duplicate') {
    phase.value = result.state === 'paid' ? 'success' : 'duplicate'
    remember('')
    void sync.run()
    return
  }
  if (result.state === 'ready') {
    element?.destroy()
    element = undefined
    if (attempt && !cancel) message.value = 'This checkout is no longer open. Review the balance before trying again.'
    remember('')
    if (cancel) return router.replace(back)
    amount.value = result.due || result.balance
    phase.value = 'choose'
    return
  }
  if (attempt !== result.previous) mount = false
  remember(result.previous!)
  element?.destroy()
  element = undefined
  if (!mount || result.state !== 'open') {
    if (result.state === 'open') timer = setTimeout(() => check(), 5000)
    phase.value = 'resume'
    return
  }
  phase.value = 'loading'
  let failure = 'Stripe.js failed to load.'
  try {
    const { loadStripe } = await import('@stripe/stripe-js/pure')
    const stripe = await loadStripe(result.key!, result.stripeAccount ? { stripeAccount: result.stripeAccount } : {})
    if (!stripe) return checkoutFailed(failure)
    if (!result.secret) return checkoutFailed('The checkout session is missing its client secret.')
    failure = 'Stripe rejected the checkout session.'
    const checkout = stripe.initCheckoutElementsSdk({ clientSecret: result.secret })
    const loaded = await checkout.loadActions()
    if (loaded.type === 'error') return checkoutFailed(failure, loaded.error)
    if (stopped) return
    actions = loaded.actions
    failure = 'Stripe could not mount the card form.'
    element = checkout.createPaymentElement()
    element.on('ready', () => { opening.value = false })
    element.on('loaderror', ({ error }) => checkoutFailed(failure, error))
    phase.value = 'entry'
    await nextTick()
    element.mount(host.value!)
  } catch (e) {
    checkoutFailed(failure, e)
  }
}

async function start() {
  if (busy.value || !online.value || !valid.value) return
  opening.value = true
  phase.value = 'loading'
  message.value = ''
  const { balance, due, previous } = info.value!
  try {
    const result = await request('start', { balance, previous, amount: amount.value, kind: amount.value === balance ? 'balance' : amount.value === due ? 'deposit' : 'custom' })
    remember(result.previous!)
    await check(true)
  } catch (e) {
    showChargeError(e)
    await check()
  }
}

function rememberTap(id: string) {
  tapIntent.value = id
  try {
    if (id) sessionStorage.setItem(tapStorageKey, id)
    else sessionStorage.removeItem(tapStorageKey)
  } catch { /* Server also tracks the open PaymentIntent. */ }
}

async function pollTap(id: string) {
  if (stopped) return
  phase.value = 'checking'
  try {
    const result = await tap.status({ orgId: orgId!, invoiceId, jobId, paymentIntentId: id })
    if (stopped) return
    info.value = {
      ...(info.value ?? { previous: null, key: undefined }),
      number: result.number,
      balance: result.balance,
      due: result.due,
      status: result.status as Summary['status'],
      amount: result.amount,
      previous: info.value?.previous ?? null,
      state: result.state as Summary['state'],
    }
    if (result.state === 'paid') {
      rememberTap('')
      phase.value = 'success'
      void sync.run()
      return
    }
    if (result.state === 'duplicate') {
      rememberTap('')
      phase.value = 'duplicate'
      return
    }
    if (result.state === 'pending') {
      timer = setTimeout(() => pollTap(id), 3000)
      return
    }
    rememberTap('')
    message.value = 'This tap is no longer open. Review the balance before trying again.'
    phase.value = 'choose'
  } catch {
    if (!stopped) timer = setTimeout(() => pollTap(id), 3000)
  }
}

async function startTap() {
  if (busy.value || !online.value || !valid.value || !tap.available.value || !orgId) return
  message.value = ''
  phase.value = 'tapping'
  try {
    const started = await tap.collect(
      { orgId, invoiceId, jobId, kind: chargeKind.value, amount: amount.value!, balance: info.value!.balance },
      (id) => rememberTap(id),
    )
    rememberTap(started.paymentIntentId)
    await pollTap(started.paymentIntentId)
  } catch (e) {
    const text = friendlyChargeError((e as Error).message, online.value)
    if (!online.value || isChargeFetchFailure((e as Error).message)) online.value = false
    message.value = text
    if (tapIntent.value) return pollTap(tapIntent.value)
    phase.value = 'choose'
    if (/declin/i.test(text)) {
      const found = state.invoices.find((i) => i.id === invoiceId)
      if (found) { recordCardDecline(found, text); void sync.run() }
    }
  }
}

async function confirmCard() {
  if (phase.value !== 'entry' || !actions || !online.value) return
  phase.value = 'processing'
  message.value = ''
  try {
    const validation = await actions.validateElements()
    if (validation.type === 'error') {
      message.value = (validation.error.validation_errors[0]?.message || validation.error.message) + ' Check the card details and try again.'
      phase.value = 'entry'
      return
    }
    const current = await request('status')
    if (current.previous !== attempt || current.state !== 'open') return check()
    if (stopped) return
    const result = await actions.confirm({ redirect: 'if_required', returnUrl: location.href, ...(current.needsEmail ? { email: email.value } : {}) })
    if (result.type === 'error') {
      message.value = result.error.message + ' Check the details or try another card.'
      if (result.error.code === 'paymentFailed') {
        const found = state.invoices.find((i) => i.id === invoiceId)
        if (found) { recordCardDecline(found, declineReason(result.error.paymentFailed.declineCode)); void sync.run() }
        if (result.error.paymentFailed.declineCode) message.value = 'Card declined. ' + message.value
        phase.value = 'entry'
        return
      }
    }
  } catch {
    message.value = 'Connection interrupted. Checking the existing payment with Stripe.'
  }
  await check()
}

watch(phase, (value) => { if (value !== 'loading' && value !== 'checking' && value !== 'entry') opening.value = false })

function updateOnline() {
  online.value = navigator.onLine
  if (online.value && isChargeFetchFailure(message.value)) message.value = ''
}
async function onResume() {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
  if (!tapIntent.value || stopped) return
  await pollTap(tapIntent.value)
}

onMounted(async () => {
  updateOnline()
  window.addEventListener('online', updateOnline)
  window.addEventListener('offline', updateOnline)
  document.addEventListener('visibilitychange', onResume)
  if (isNativeApp()) resumeHandle = await CapApp.addListener('resume', onResume)
  try { attempt = sessionStorage.getItem(storageKey) || '' } catch { /* Storage disabled */ }
  try { tapIntent.value = sessionStorage.getItem(tapStorageKey) || '' } catch { /* Storage disabled */ }
  if (tapToPayOffered()) void tap.probe()
  if (online.value && !attempt) await sync.run()
  if (tapIntent.value && online.value) await pollTap(tapIntent.value)
  else await check()
})
onBeforeRouteLeave(() => phase.value !== 'processing' && phase.value !== 'tapping')
onBeforeUnmount(() => {
  stopped = true
  clearTimeout(timer)
  element?.destroy()
  window.removeEventListener('online', updateOnline)
  window.removeEventListener('offline', updateOnline)
  document.removeEventListener('visibilitychange', onResume)
  void resumeHandle?.remove()
  if (phase.value === 'tapping') void tap.cancelCollect()
})
</script>

<template>
  <main class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="text-xl font-bold mb-3">Charge card · Invoice {{ info?.number }}</h1>
    <div class="card p-4 space-y-4" aria-live="polite">
      <div v-if="phase === 'success'">
        <div v-if="info?.status === 'paid'" class="celebrate-mark">
          <CelebrationBurst />
          <CheckDraw :size="56" />
        </div>
        <h2 class="text-2xl font-bold text-success">Paid {{ money(info!.amount!) }} by card</h2>
      </div>
      <p v-if="phase === 'duplicate'" class="warn-box">Extra payment received. Do not charge again. Contact the office for a Stripe refund.</p>
      <p v-if="info" class="capitalize">{{ info.status }} · {{ money(info.balance) }} still due</p>
      <p v-if="!online" class="warn-box">Card payments need a connection. Reconnect to continue.</p>
      <p v-if="busy && phase !== 'processing'" role="status" class="flex items-center gap-2 min-h-6">
        <UIcon name="i-lucide-loader-circle" class="animate-spin size-5 shrink-0" aria-hidden="true" />
        <span>{{ statusText }}</span>
      </p>
      <p v-else-if="phase === 'processing' || phase === 'tapping'" role="status" class="sr-only">{{ phase === 'tapping' ? 'Waiting for the customer to tap.' : 'Processing payment…' }}</p>
      <p v-if="phase === 'tapping'" class="muted">Ask the customer to hold their card or phone at the top of the iPhone. You can cancel if they need to stop.</p>
      <UButton v-if="phase === 'tapping'" block variant="soft" @click="tap.cancelCollect()">Cancel tap</UButton>
      <p v-if="message && !busy && phase !== 'success'" role="alert" class="warn-box">{{ message }}</p>
      <template v-if="phase === 'choose' && info && info.status !== 'paid'">
        <UButton variant="soft" @click="amount = info.balance">Full balance {{ money(info.balance) }}</UButton>
        <UButton v-if="info.due" variant="soft" @click="amount = info.due">Deposit {{ money(info.due) }}</UButton>
        <label class="field">Amount to charge ($)
          <input v-model.number="amount" class="input" type="number" min="0.50" step="0.01" inputmode="decimal" :max="info.balance" :aria-invalid="!!amountProblem || undefined" aria-describedby="charge-amount-problem">
        </label>
        <p v-if="amountProblem" id="charge-amount-problem" class="warn-box" role="alert" data-testid="charge-amount-problem">{{ amountProblem }}</p>
        <UButton v-if="tap.available.value" block size="xl" icon="i-lucide-nfc" :disabled="!online || !valid" data-testid="tap-to-pay" @click="startTap">Tap to Pay {{ money(amount || 0) }}</UButton>
        <UButton block size="xl" :variant="tap.available.value ? 'soft' : undefined" :disabled="!online || !valid" @click="start">Enter card securely</UButton>
        <p v-if="tap.available.value" class="muted">Customer taps a contactless card or phone on this iPhone. Card entry and a pay link stay available.</p>
      </template>
      <template v-if="phase === 'unavailable'">
        <p data-testid="stripe-not-connected">Connect Stripe in Settings to take cards here. You can still send a pay link or record a payment.</p>
        <NuxtLink v-if="can.manage" to="/settings" class="btn soft block min-h-11" data-testid="charge-settings">Settings → Payments</NuxtLink>
        <NuxtLink v-if="invoiceId" :to="back" class="btn soft block min-h-11" data-testid="charge-send-link">Send pay link</NuxtLink>
        <NuxtLink v-if="invoiceId" :to="`${back}?pay=1`" class="btn soft block min-h-11" data-testid="charge-record">Record payment</NuxtLink>
      </template>
      <template v-if="phase === 'resume'">
        <p>{{ info?.state === 'changed' ? 'Invoice changed. Cancel this checkout and verify the balance.' : 'Stripe still has an open checkout. Checking automatically. Continue this checkout or cancel it before starting another.' }}</p>
        <UButton v-if="info?.state === 'open'" block :disabled="!online" @click="check(true)">Continue {{ money(info.amount!) }} checkout</UButton>
        <UButton block variant="soft" @click="check()">Check payment</UButton>
      </template>
      <form v-show="phase === 'entry' || phase === 'processing'" class="space-y-4" @submit.prevent="confirmCard">
        <label v-if="info?.needsEmail" class="field">Customer email<input v-model="email" type="email" required class="input"></label>
        <div v-if="opening" class="flex items-center justify-center gap-2 min-h-24 rounded-lg muted" role="status">
          <UIcon name="i-lucide-loader-circle" class="animate-spin size-5 shrink-0" aria-hidden="true" />
          <span>Opening secure card form…</span>
        </div>
        <div ref="host" />
        <UButton type="submit" block size="xl" :disabled="!online || busy || opening" :loading="phase === 'processing'">Charge {{ money(info?.amount || 0) }}</UButton>
      </form>
      <template v-if="phase === 'entry' || phase === 'resume'">
        <UButton variant="ghost" :disabled="!online" @click="check(false, true)">Cancel checkout</UButton>
        <p class="muted">After canceling, the office can send a pay link or use Record payment for money already collected.</p>
      </template>
      <UButton v-else-if="!busy" variant="ghost" @click="router.replace(back)">Back to {{ invoiceId ? 'invoice' : 'job' }}</UButton>
      <UButton v-if="phase === 'error'" :disabled="!online" @click="check()">Retry</UButton>
    </div>
  </main>
</template>

<style scoped>
.celebrate-mark { position: relative; display: grid; place-items: center; margin: 0 auto 10px; width: 56px; }
</style>
