// Payment math for invoices, shared by the app, the server and unit tests.
// Pure: no storage, no network, no Vue.
import type { Deposit, Invoice, Payment } from './types'

/** Cents-safe money: two decimals, never floats like 0.1 + 0.2. */
export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100
export const sumMoney = (ns: number[]) => ns.reduce((t, n) => round2(t + (Number(n) || 0)), 0)

/**
 * Every payment on an invoice, oldest first. Invoices made before partial
 * payments store a single `payment`; treat it as a one-item list.
 */
export function paymentsOf(inv: Pick<Invoice, 'payment' | 'payments'>): Payment[] {
  const list = inv.payments?.length ? [...inv.payments] : []
  const legacy = inv.payment
  if (legacy && !list.some((p) => (legacy.id && p.id === legacy.id) || (!legacy.id && p.at === legacy.at && p.amount === legacy.amount))) list.push(legacy)
  return list.sort((a, b) => (a.at || '').localeCompare(b.at || ''))
}

/** Same key the invoice merge uses: id, then Stripe session, then time/method/amount. */
export function paymentKey(p: Pick<Payment, 'id' | 'at' | 'method' | 'amount'> & { stripe?: { sessionId?: string } }): string {
  return p.id || (p.stripe?.sessionId ? `stripe:${p.stripe.sessionId}` : `${p.at}|${p.method}|${p.amount}`)
}

export const paidTotal = (inv: Pick<Invoice, 'total' | 'payment' | 'payments'>) => sumMoney(paymentsOf(inv).map((p) => p.amount))
export const balanceOf = (inv: Pick<Invoice, 'total' | 'payment' | 'payments'>) => Math.max(0, round2(inv.total - paidTotal(inv)))
export const isPaid = (inv: Pick<Invoice, 'total' | 'payment' | 'payments'>) => paidTotal(inv) >= round2(inv.total) - 0.005
export const statusOf = (inv: Pick<Invoice, 'total' | 'payment' | 'payments'>): Invoice['status'] => {
  // A $0 invoice has nothing to collect. Label it Paid so a $0 balance is not "Unpaid".
  if (isPaid(inv)) return 'paid'
  const paid = paidTotal(inv)
  if (paid <= 0) return 'unpaid'
  return 'partial'
}

/** What the customer was asked to put down. Capped at the total; never negative. */
export function depositAmountFor(total: number, type: Deposit['type'], value: number) {
  const t = Math.max(0, round2(total))
  if (type === 'percent') return Math.min(t, round2(t * Math.min(100, Math.max(0, value)) / 100))
  return Math.min(t, Math.max(0, round2(value)))
}

/** Deposit still to pay: requested amount minus what's already been collected. */
export const depositDue = (inv: Pick<Invoice, 'total' | 'deposit' | 'payment' | 'payments'>) =>
  inv.deposit ? Math.max(0, round2(Math.min(inv.total, inv.deposit.amount) - paidTotal(inv))) : 0

/**
 * Amount to pre-fill when taking a payment and to show on the money bar:
 * the deposit while one is still due, otherwise the balance.
 */
export function payAmountFor(inv: Pick<Invoice, 'total' | 'deposit' | 'payment' | 'payments'>) {
  const dep = depositDue(inv)
  return dep > 0 ? dep : balanceOf(inv)
}

/**
 * Add one payment and work out the resulting status. `payment` (the legacy
 * single-payment field) is kept for old app versions: set only once the
 * invoice is fully paid.
 */
export function applyPayment<T extends Invoice>(inv: T, payment: Payment): T {
  const payments = [...paymentsOf(inv), payment]
  const next = { ...inv, payments, updatedAt: payment.at }
  const paid = sumMoney(payments.map((p) => p.amount))
  if (paid >= round2(inv.total) - 0.005) {
    next.status = 'paid'
    next.payment = { ...payment, amount: paid }
  } else {
    next.status = paid > 0 ? 'partial' : 'unpaid'
    delete next.payment
  }
  return next
}

/** Can this amount be taken right now? Rejects overpayment (not a silent tip). */
export function paymentProblem(inv: Pick<Invoice, 'total' | 'payment' | 'payments'>, amount: number): string | null {
  const a = round2(amount)
  const balance = balanceOf(inv)
  if (!Number.isFinite(a) || a <= 0) return a < 0 ? 'Amount must be more than $0.' : 'Enter the amount paid.'
  if (a < 0.01) return 'Enter an amount of at least $0.01.'
  if (a > balance + 0.005) return balance > 0 ? `That’s more than the ${balance.toFixed(2)} still due.` : 'This invoice is already paid in full.'
  return null
}

/** Money actually collected in a month: every payment, not just paid-in-full invoices. */
export function paidInMonth(invoices: Invoice[], now = new Date()) {
  let total = 0
  let count = 0
  for (const inv of invoices) {
    for (const p of paymentsOf(inv)) {
      const d = new Date(p.at)
      if (Number.isNaN(d.getTime()) || d.getFullYear() !== now.getFullYear() || d.getMonth() !== now.getMonth()) continue
      total += Number(p.amount) || 0
      count++
    }
  }
  return { total: round2(total), count }
}

/** What customers still owe: the balance on every invoice not paid in full. */
export function unpaidTotals(invoices: Invoice[]) {
  const open = invoices.filter((i) => !isPaid(i) && i.total > 0)
  return { total: round2(sumMoney(open.map(balanceOf))), count: open.length }
}

const usdWhole = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0, minimumFractionDigits: 0 })
const usdCents = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 })
/** Same rule as money(): whole dollars have no cents; any cents use two digits. */
const formatMoney = (n: number) => {
  const cents = Math.round(round2(n) * 100)
  return (Math.abs(cents) % 100 === 0 ? usdWhole : usdCents).format(cents / 100)
}

/** Card, cash, check, or online. A blank method is dropped, so it cannot throw. */
function methodKind(method?: string | null): 'card' | 'cash' | 'check' | 'online' | null {
  const key = (method ?? '').trim().toLowerCase()
  if (!key) return null
  if (key === 'card' || key === 'cash' || key === 'check') return key
  return 'online'
}

/**
 * What the customer reads for the methods used, oldest first, no repeats.
 * "Paid online" only when that is the whole value. Inside a list it is "online".
 * The first word is capitalized: "Card", "Cash and online", "Card, check and online".
 * Null when every method is blank, so the receipt can hide the row.
 */
export function customerMethodPhrase(methods: Array<string | null | undefined>): string | null {
  const kinds: Array<'card' | 'cash' | 'check' | 'online'> = []
  for (const method of methods) {
    const kind = methodKind(method)
    if (kind && !kinds.includes(kind)) kinds.push(kind)
  }
  if (kinds.length === 0) return null
  if (kinds.length === 1 && kinds[0] === 'online') return 'Paid online'
  const words = kinds.map((k) => k as string)
  words[0] = words[0]!.charAt(0).toUpperCase() + words[0]!.slice(1)
  if (words.length === 1) return words[0]!
  if (words.length === 2) return `${words[0]} and ${words[1]}`
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

export interface CustomerPayment { amount: number, method?: string | null, at?: string }
export interface CustomerPayState {
  status: 'unpaid' | 'partial' | 'paid'
  paid: number
  balance: number
  /** The amount still due, formatted, while a balance remains. */
  stillDue: string | null
  /** "Paid so far $X" while a balance remains. */
  paidSoFar: string | null
  /** Customer-facing method phrase once paid in full. Null when every method is blank. */
  method: string | null
  paidAt: string
}

/**
 * Paid, part paid, or unpaid from the payments on the invoice. The stored
 * status flag is not an input: the amounts decide.
 */
export function customerPayState(total: number, payments: CustomerPayment[]): CustomerPayState {
  const ordered = [...payments].sort((a, b) => (a.at || '').localeCompare(b.at || ''))
  const paid = sumMoney(ordered.map((p) => p.amount))
  const due = round2(total)
  const balance = Math.max(0, round2(due - paid))
  const status: CustomerPayState['status'] = paid <= 0 ? 'unpaid' : paid >= due - 0.005 ? 'paid' : 'partial'
  return {
    status,
    paid,
    balance,
    stillDue: status === 'partial' ? formatMoney(balance) : null,
    paidSoFar: status === 'partial' ? `Paid so far ${formatMoney(paid)}` : null,
    method: status === 'paid' ? customerMethodPhrase(ordered.map((p) => p.method)) : null,
    paidAt: status === 'paid' ? (ordered.at(-1)?.at ?? '') : '',
  }
}

/** Merge payment lists from two copies of an invoice without double-counting. */
export function mergePayments(...lists: Payment[][]): Payment[] {
  const seen = new Map<string, Payment>()
  for (const p of lists.flat()) {
    if (!p) continue
    const key = paymentKey(p)
    if (!seen.has(key)) seen.set(key, p)
  }
  return [...seen.values()].sort((a, b) => (a.at || '').localeCompare(b.at || ''))
}
