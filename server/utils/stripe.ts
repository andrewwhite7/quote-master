import process from 'node:process'
import Stripe from 'stripe'
import type { H3Event } from 'h3'
import { balanceOf, depositDue, paidTotal, paymentsOf } from '../../app/utils/payments'

// Stripe, server side only. Keys live in Vercel env vars:
//   STRIPE_SECRET_KEY      sk_test_... now; sk_live_... at go-live (no code change)
//   STRIPE_WEBHOOK_SECRET  whsec_... from the webhook endpoint in the Stripe dashboard
//
// STRIPE_API_BASE is for the e2e tests only (a local stand-in for Stripe's
// API). Ignored with a live key, on Vercel, and unless it points at localhost.
// A qa_sandbox company cannot start checkout with a live key (sk_live or rk_live).
// Test keys are allowed. Restricted rk_ keys stay off for every company.

let client: Stripe | null = null
let clientKey = ''

export const stripeKey = () => process.env.STRIPE_SECRET_KEY?.trim() || ''
export const stripeEnabled = () => /^sk_(test|live)_/.test(stripeKey())
export const stripeTestMode = () => stripeKey().startsWith('sk_test_')

/**
 * True for live secret keys (sk_live) and restricted live keys (rk_live).
 * Everything else (sk_test, rk_test, empty, unknown) is not live. Use this
 * everywhere the key's mode matters; never test for 'sk_live_' directly.
 */
export function keyLivemode(secretKey: string = stripeKey()): boolean {
  return /^(sk|rk)_live/.test(secretKey.trim().toLowerCase())
}

const liveSecretKey = keyLivemode

/**
 * QA sandbox companies cannot start a charge on a live key. Test keys are
 * allowed. Returns the customer-facing message, or null when checkout may proceed.
 * The message never includes the key. This does not turn rk_ keys on for other companies.
 */
export function qaSandboxChargeRefusal(qaSandbox: boolean, secretKey: string): string | null {
  if (!qaSandbox || !liveSecretKey(secretKey)) return null
  return 'This QA company can’t take live card payments. Use a Stripe test key.'
}

/**
 * The e2e stand-in (http://localhost only). A value set on Vercel, a live key,
 * or any other host is ignored so Connect and Checkout keep talking to Stripe.
 */
export function stripeApiBase(env: Record<string, string | undefined> = process.env): URL | null {
  if (env.VERCEL) return null
  if (keyLivemode(env.STRIPE_SECRET_KEY || '')) return null
  const raw = env.STRIPE_API_BASE?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') return null
    return url
  } catch {
    return null
  }
}

export function stripe(): Stripe {
  const key = stripeKey()
  if (!stripeEnabled()) throw createError({ statusCode: 503, statusMessage: 'Online card payments aren’t set up yet. Please call us to pay.' })
  const base = stripeApiBase()
  const cacheKey = `${key}|${base?.href ?? ''}`
  if (client && clientKey === cacheKey) return client
  client = new Stripe(key, {
    maxNetworkRetries: 2,
    timeout: 20_000,
    ...(base ? { host: base.hostname, port: Number(base.port) || (base.protocol === 'https:' ? 443 : 80), protocol: base.protocol.replace(':', '') as 'http' | 'https' } : {}),
  })
  clientKey = cacheKey
  return client
}

export const toCents = (dollars: number) => Math.round(Number(dollars) * 100)

/** Customer-safe view of an invoice (no costs, no internal ids beyond what's needed). */
export interface PublicInvoice {
  number: number
  status: 'unpaid' | 'partial' | 'paid'
  createdAt: string
  description: string
  customer: { name: string, address: string }
  items: Array<{ name: string, description?: string, qty: number }>
  total: number
  /** Deposit requested, and how much of it is still to collect. */
  deposit: { amount: number, due: number } | null
  paidTotal: number
  balance: number
  payments: Array<{ amount: number, at: string, method: string }>
  /** The payment that completed it (for a receipt). */
  paid: { method: string, amount: number, at: string } | null
}

interface InvoiceData {
  number?: number
  status?: string
  createdAt?: string
  description?: string
  serviceAddress?: string
  customer?: { name?: string, email?: string, address?: string }
  items?: Array<{ name?: string, description?: string, qty?: number, price?: number }>
  total?: number
  payment?: { id?: string, method?: string, amount?: number, at?: string, by?: string, stripe?: { sessionId: string, paymentIntentId: string | null } }
  payments?: Array<{ id?: string, method?: string, amount?: number, at?: string, by?: string, stripe?: { sessionId: string, paymentIntentId: string | null } }>
  deposit?: { type?: 'amount' | 'percent', value?: number, amount?: number, requestedAt?: string }
}

export function publicInvoice(number: number, d: InvoiceData): PublicInvoice {
  const inv = { total: Number(d.total) || 0, payment: d.payment as never, payments: (d.payments ?? []) as never, deposit: d.deposit as never } as never as Parameters<typeof paidTotal>[0]
  const paid = paidTotal(inv)
  const balance = balanceOf(inv)
  const status: PublicInvoice['status'] = d.status === 'paid' || balance <= 0.005 ? 'paid' : paid > 0 ? 'partial' : 'unpaid'
  return {
    number,
    status,
    createdAt: d.createdAt ?? '',
    description: d.description ?? '',
    customer: { name: d.customer?.name ?? '', address: d.serviceAddress || d.customer?.address || '' },
    items: (d.items ?? []).map((i) => ({ name: i.name ?? '', ...(i.description ? { description: i.description } : {}), qty: Number(i.qty) || 0 })),
    total: Number(d.total) || 0,
    deposit: d.deposit?.amount ? { amount: Number(d.deposit.amount), due: depositDue(inv) } : null,
    paidTotal: paid,
    balance,
    payments: paymentsOf(inv).map((p) => ({ amount: Number(p.amount) || 0, at: p.at, method: p.method })),
    paid: status === 'paid' ? { method: d.payment?.method ?? '', amount: paid, at: d.payment?.at ?? paymentsOf(inv).at(-1)?.at ?? '' } : null,
  }
}

/** The invoice behind a pay link, or a customer-facing error. */
export async function invoiceForToken(token: string) {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) throw createError({ statusCode: 404, statusMessage: 'Invoice not found' })
  const db = adminClient()
  const { data: link } = await db.from('invoice_links').select('*').eq('token', token).maybeSingle()
  if (!link || link.revoked) throw createError({ statusCode: 404, statusMessage: 'Invoice not found' })
  const { data: row } = await db.from('invoices').select('number, data, deleted, checkout_session_id, terminal_payment_intent_id').eq('org_id', link.org_id).eq('id', link.invoice_id).maybeSingle()
  if (!row || row.deleted) throw createError({ statusCode: 410, statusMessage: 'This invoice is no longer available' })
  return { link, row: row as { number: number, data: InvoiceData & Record<string, unknown>, deleted: boolean, checkout_session_id: string | null, terminal_payment_intent_id: string | null } }
}

/** Create (or reuse) the pay link for an invoice. The invoice must be uploaded. */
export async function upsertPayLink(event: H3Event, orgId: string, invoiceId: string, userId: string) {
  const db = adminClient()
  const { data: inv } = await db.from('invoices').select('id, number, data').eq('org_id', orgId).eq('id', invoiceId).eq('deleted', false).maybeSingle()
  if (!inv) throw createError({ statusCode: 409, statusMessage: 'This invoice hasn’t finished saving yet. Try again in a moment.' })
  const { data: existing } = await db.from('invoice_links').select('token').eq('org_id', orgId).eq('invoice_id', invoiceId).maybeSingle()
  let token = existing?.token as string | undefined
  if (!token) {
    token = newToken()
    const { error } = await db.from('invoice_links').insert({ token, org_id: orgId, invoice_id: invoiceId, created_by: userId })
    if (error) {
      // Two taps at once: the other one won.
      const { data: again } = await db.from('invoice_links').select('token').eq('org_id', orgId).eq('invoice_id', invoiceId).maybeSingle()
      if (!again) throw createError({ statusCode: 500, statusMessage: error.message })
      token = again.token as string
    }
  }
  return { token, url: `${appOrigin(event)}/pay/${token}`, invoice: inv as { id: string, number: number, data: InvoiceData } }
}
