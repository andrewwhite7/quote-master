// Today "Getting started" checklist (#305). Milestones complete from real data.
import type { CatalogItem, Quote, Settings } from './types'
import { connectDone, type ConnectState } from './stripeConnect'

/** Per-user, per-company "Hide" for the checklist (not shared with the team). */
export const checklistHideKey = (userId: string, orgId: string) => `qm.gs.hidden.${userId}.${orgId}`

export interface ChecklistItem { key: 'company' | 'pricebook' | 'stripe' | 'quote', label: string, done: boolean, to: string }
export interface Checklist { visible: boolean, items: ChecklistItem[], done: number, total: number, complete: boolean }

export interface ChecklistInput {
  settings: Pick<Settings, 'onboardedAt' | 'checklistDismissed' | 'businessName' | 'phone'>
  catalog: Pick<CatalogItem, 'price' | 'starter' | 'variants'>[]
  quotes: Pick<Quote, 'status'>[]
  /** Owner or admin. */
  manage: boolean
  /** public.stripeConnect runtime flag. Hidden (and not counted) when off. */
  stripeConnect: boolean
  /** Stripe Connect state. The item is done only when `ready`, not when an account merely exists. */
  stripeState?: ConnectState
}

/** An item the company has priced itself: a real price that is no longer a starter placeholder. */
export const isPriced = (c: Pick<CatalogItem, 'price' | 'starter' | 'variants'>) =>
  !c.starter && (c.price > 0 || !!c.variants?.some((v) => v.price > 0))

export function deriveChecklist(i: ChecklistInput): Checklist {
  const items: ChecklistItem[] = [
    { key: 'company', label: 'Add your company info', done: !!i.settings.businessName?.trim() && !!i.settings.phone?.trim(), to: '/settings' },
    { key: 'pricebook', label: 'Set prices in your pricebook', done: i.catalog.some(isPriced), to: '/pricebook' },
  ]
  if (i.stripeConnect) items.push({ key: 'stripe', label: 'Connect Stripe for card payments', done: connectDone(i.stripeState), to: '/settings' })
  items.push({ key: 'quote', label: 'Send your first quote', done: i.quotes.some((q) => q.status !== 'draft'), to: '/quotes' })
  const done = items.filter((x) => x.done).length
  const complete = done === items.length
  return {
    visible: i.manage && !!i.settings.onboardedAt && !i.settings.checklistDismissed && !complete,
    items, done, total: items.length, complete,
  }
}
