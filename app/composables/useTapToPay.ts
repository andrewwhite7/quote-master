import { Capacitor } from '@capacitor/core'
import { tapToPayErrorMessage, tapToPayOffered } from '~/utils/tapToPay'
import { presentHowToTap } from '~/utils/tapToPayNative'

type Api = ReturnType<typeof useApi>

let listenersReady = false
let initialized = false
let tokenWaiter: { resolve: () => void, reject: (e: Error) => void } | null = null
let currentOrgId = ''
let currentApi: Api | null = null

async function ensureListeners() {
  if (listenersReady) return
  const { StripeTerminal, TerminalEventsEnum } = await import('@capacitor-community/stripe-terminal')
  await StripeTerminal.addListener(TerminalEventsEnum.RequestedConnectionToken, async () => {
    try {
      if (!currentApi || !currentOrgId) throw new Error('Sign in first')
      const { secret } = await currentApi<{ secret: string }>('/api/terminal/connection-token', 'POST', { orgId: currentOrgId })
      if (!secret) throw new Error('Missing connection token')
      await StripeTerminal.setConnectionToken({ token: secret })
      tokenWaiter?.resolve()
    } catch (e) {
      try { await StripeTerminal.setConnectionToken({ token: '' }) } catch { /* pending fetch must settle */ }
      tokenWaiter?.reject(e instanceof Error ? e : new Error(tapToPayErrorMessage(e)))
    } finally {
      tokenWaiter = null
    }
  })
  listenersReady = true
}

export function useTapToPay() {
  const api = useApi()
  const available = ref(false)
  const linking = ref(false)

  async function probe() {
    available.value = false
    if (!tapToPayOffered()) return false
    try {
      const { TapToPayNative } = await import('~/utils/tapToPayNative')
      const { supported } = await TapToPayNative.isSupported()
      available.value = supported
      return supported
    } catch {
      available.value = Capacitor.getPlatform() === 'ios'
      return available.value
    }
  }

  async function prepare(orgId: string) {
    currentApi = api
    currentOrgId = orgId
    await ensureListeners()
    const { StripeTerminal } = await import('@capacitor-community/stripe-terminal')
    const loc = await api<{ locationId: string, stripeAccount: string | null, displayName: string, testMode: boolean }>('/api/terminal/location', 'POST', { orgId })
    if (!initialized) {
      await StripeTerminal.initialize({ isTest: loc.testMode })
      initialized = true
    }
    if (Capacitor.getPlatform() === 'ios') {
      linking.value = true
      try {
        const { isLinked } = await StripeTerminal.isTapToPayAccountLinked(loc.stripeAccount ? { onBehalfOf: loc.stripeAccount } : undefined)
        if (!isLinked) await presentHowToTap()
      } catch { /* discovery below still decides support */ }
      linking.value = false
    }
    return loc
  }

  async function collect(opts: { orgId: string, invoiceId: string, jobId: string, kind: string, amount: number, balance: number }, onIntent?: (id: string) => void) {
    const loc = await prepare(opts.orgId)
    const { StripeTerminal, TerminalConnectTypes } = await import('@capacitor-community/stripe-terminal')
    const { readers } = await StripeTerminal.discoverReaders({ type: TerminalConnectTypes.TapToPay, locationId: loc.locationId })
    const reader = readers[0]
    if (!reader) throw new Error('This iPhone cannot take Tap to Pay. Enter the card or send a pay link.')
    await StripeTerminal.connectReader({
      reader,
      autoReconnectOnUnexpectedDisconnect: true,
      merchantDisplayName: loc.displayName,
      ...(loc.stripeAccount ? { onBehalfOf: loc.stripeAccount } : {}),
    })
    const started = await api<{ paymentIntentId: string, clientSecret: string, amount: number, status: string }>('/api/terminal/intent', 'POST', {
      orgId: opts.orgId, invoiceId: opts.invoiceId, jobId: opts.jobId, kind: opts.kind, amount: opts.amount, balance: opts.balance,
    })
    onIntent?.(started.paymentIntentId)
    if (started.status === 'succeeded' || started.status === 'processing') return started
    try {
      await StripeTerminal.collectPaymentMethod({ paymentIntent: started.clientSecret })
      await StripeTerminal.confirmPaymentIntent()
    } catch (e) {
      const message = tapToPayErrorMessage(e)
      if (/canceled/i.test(message)) {
        const canceled = await api<{ state: string }>('/api/terminal/cancel', 'POST', { orgId: opts.orgId, invoiceId: opts.invoiceId, jobId: opts.jobId, paymentIntentId: started.paymentIntentId }).catch(() => ({ state: 'pending' }))
        if (canceled.state === 'ready') onIntent?.('')
      }
      throw new Error(message)
    }
    return started
  }

  async function cancelCollect() {
    try {
      const { StripeTerminal } = await import('@capacitor-community/stripe-terminal')
      await StripeTerminal.cancelCollectPaymentMethod()
    } catch { /* nothing in flight */ }
  }

  async function status(body: { orgId: string, invoiceId: string, jobId: string, paymentIntentId: string }) {
    return api<{ state: string, amount?: number, balance: number, status: string, number: number, due: number }>('/api/terminal/status', 'POST', body)
  }

  return { available, linking, probe, prepare, collect, cancelCollect, status }
}
