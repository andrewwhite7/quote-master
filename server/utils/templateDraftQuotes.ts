// Quote history for template drafts.
//
// SquatchFlow stores a customer acceptance as status "approved". That is the
// accepted outcome (the quote was won). Status "sent" was only sent. Drafts
// and declined quotes are ignored. An accepted quote weighs more than a sent
// one. The model receives item ids, counts, tiers, and outcomes. Customer
// names, addresses, phone numbers, email, notes, and titles are never copied.

export const SENT_WEIGHT = 1
export const ACCEPTED_WEIGHT = 3

const MAX_QUOTES = 400
const MAX_TOGETHER = 30
const MAX_LAYOUTS = 12

export interface QuoteHistoryRow {
  id?: string
  orgId?: string
  org_id?: string
  deleted?: boolean
  status?: string
  /** Present when a test or an older read passed the whole row. Customer fields on it are ignored. */
  data?: unknown
  options?: unknown
  add_ons?: unknown
  addOns?: unknown
  picked?: unknown
  picked_addons?: unknown
}

export interface QuoteSignal {
  outcome: 'sent' | 'accepted'
  /** Item sets that were on one option together with the add-ons the customer had selected. */
  groups: string[][]
  options: { tier: string, itemIds: string[] }[]
  addOnIds: string[]
  /** Chosen option plus selected add-ons. Item ids only. Empty unless the quote was accepted. */
  pickedIds: string[]
  pickedTier?: string
}

export interface QuoteTogether {
  itemIds: string[]
  sent: number
  accepted: number
  weight: number
}

export interface QuoteLayout {
  options: { tier: string, itemIds: string[] }[]
  addOnIds: string[]
  sent: number
  accepted: number
  weight: number
  picked: { tier: string, count: number }[]
}

/** What the model is allowed to see about quotes. No per-quote rows and no customer fields. */
export interface QuoteBrief {
  together: QuoteTogether[]
  layouts: QuoteLayout[]
}

export interface QuoteHistory {
  together: QuoteTogether[]
  layouts: QuoteLayout[]
  signals: QuoteSignal[]
}

export interface DraftQuoteStats {
  acceptedTogether: number
  sentTogether: number
  pickedTier?: string
  pickedCount?: number
}

export function quoteWeight(sent: number, accepted: number): number {
  return sent * SENT_WEIGHT + accepted * ACCEPTED_WEIGHT
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value
  if (typeof value !== 'string' || !value.startsWith('[')) return []
  try {
    const parsed = JSON.parse(value) as unknown
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function clipTier(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40)
}

function catalogIdOf(value: unknown): string {
  const rec = asObject(value)
  return typeof rec?.catalogId === 'string' ? rec.catalogId : ''
}

function keepIds(ids: string[], allowed: ReadonlySet<string>): string[] {
  const out: string[] = []
  for (const id of ids) {
    if (!id || !allowed.has(id) || out.includes(id)) continue
    out.push(id)
  }
  return out
}

function rowOrg(row: QuoteHistoryRow): string {
  if (typeof row.orgId === 'string' && row.orgId) return row.orgId
  if (typeof row.org_id === 'string' && row.org_id) return row.org_id
  return ''
}

function rowStatus(row: QuoteHistoryRow): string {
  if (typeof row.status === 'string' && row.status.trim()) return row.status.trim()
  const data = asObject(row.data)
  return typeof data?.status === 'string' ? data.status.trim() : ''
}

function rowOptions(row: QuoteHistoryRow): unknown[] {
  if (row.options !== undefined) return asArray(row.options)
  return asArray(asObject(row.data)?.options)
}

function rowAddOns(row: QuoteHistoryRow): unknown[] {
  if (row.add_ons !== undefined) return asArray(row.add_ons)
  if (row.addOns !== undefined) return asArray(row.addOns)
  return asArray(asObject(row.data)?.addOns)
}

function rowPicked(row: QuoteHistoryRow): string {
  if (typeof row.picked === 'string') return row.picked
  const approval = asObject(asObject(row.data)?.approval)
  return typeof approval?.optionId === 'string' ? approval.optionId : ''
}

function rowPickedAddOns(row: QuoteHistoryRow): string[] {
  const raw = row.picked_addons !== undefined
    ? row.picked_addons
    : asObject(asObject(row.data)?.approval)?.addOnIds
  return asArray(raw).filter((id): id is string => typeof id === 'string')
}

function outcomeOf(status: string): 'sent' | 'accepted' | null {
  if (status === 'approved') return 'accepted'
  if (status === 'sent') return 'sent'
  return null
}

function eligible(row: QuoteHistoryRow, orgId: string): boolean {
  if (row.deleted) return false
  if (rowOrg(row) !== orgId) return false
  return outcomeOf(rowStatus(row)) != null
}

/** Catalog ids mentioned on this company's sent and accepted quotes. Ids only. */
export function catalogIdsOnQuotes(rows: QuoteHistoryRow[], orgId: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const row of rows.slice(0, MAX_QUOTES)) {
    if (!eligible(row, orgId)) continue
    for (const option of rowOptions(row)) {
      const items = asArray(asObject(option)?.items)
      for (const line of items) {
        const id = catalogIdOf(line)
        if (!id || seen.has(id)) continue
        seen.add(id)
        out.push(id)
      }
    }
    for (const addOn of rowAddOns(row)) {
      const id = catalogIdOf(addOn)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

function readSignal(row: QuoteHistoryRow, orgId: string, allowed: ReadonlySet<string>): QuoteSignal | null {
  if (!eligible(row, orgId)) return null
  const outcome = outcomeOf(rowStatus(row))
  if (!outcome) return null
  const pickedOptionId = rowPicked(row)
  const pickedAddOnIds = new Set(rowPickedAddOns(row))
  const options: { tier: string, itemIds: string[] }[] = []
  let pickedTier = ''
  let pickedItemIds: string[] = []

  for (const option of rowOptions(row).slice(0, 8)) {
    const rec = asObject(option)
    if (!rec) continue
    const itemIds = keepIds(asArray(rec.items).slice(0, 12).map(catalogIdOf), allowed)
    if (!itemIds.length) continue
    const tier = clipTier(rec.tier)
    options.push({ tier, itemIds })
    if (typeof rec.id === 'string' && rec.id === pickedOptionId) {
      pickedTier = tier
      pickedItemIds = itemIds
    }
  }
  if (!options.length) return null

  const addOnIds: string[] = []
  const selectedAddOns: string[] = []
  for (const addOn of rowAddOns(row).slice(0, 30)) {
    const rec = asObject(addOn)
    if (!rec) continue
    const id = catalogIdOf(rec)
    if (!allowed.has(id)) continue
    if (!addOnIds.includes(id)) addOnIds.push(id)
    const selected = rec.selected === true || (typeof rec.id === 'string' && pickedAddOnIds.has(rec.id))
    if (selected && !selectedAddOns.includes(id)) selectedAddOns.push(id)
  }

  const groups: string[][] = []
  const pickedIds = outcome === 'accepted' && pickedItemIds.length
    ? [...pickedItemIds]
    : []
  if (pickedIds.length) {
    for (const id of selectedAddOns) if (!pickedIds.includes(id)) pickedIds.push(id)
    if (pickedIds.length >= 2) groups.push([...pickedIds])
  } else if (outcome === 'sent') {
    for (const option of options) {
      const group = [...option.itemIds]
      for (const id of selectedAddOns) if (!group.includes(id)) group.push(id)
      if (group.length >= 2) groups.push(group)
    }
  }

  const signal: QuoteSignal = { outcome, groups, options, addOnIds, pickedIds }
  if (outcome === 'accepted' && pickedTier) signal.pickedTier = pickedTier
  return signal
}

function layoutKey(signal: QuoteSignal): string {
  const options = signal.options
    .map(option => `${option.tier}:${[...option.itemIds].sort().join(',')}`)
    .join('|')
  return `${options}#${[...signal.addOnIds].sort().join(',')}`
}

function byWeight(a: { weight: number, accepted: number, sent: number }, b: { weight: number, accepted: number, sent: number }): number {
  return b.weight - a.weight || b.accepted - a.accepted || b.sent - a.sent
}

export function aggregateQuoteHistory(rows: QuoteHistoryRow[], orgId: string, catalogIds: ReadonlySet<string>): QuoteHistory {
  const signals = rows
    .slice(0, MAX_QUOTES)
    .flatMap(row => {
      const signal = readSignal(row, orgId, catalogIds)
      return signal ? [signal] : []
    })

  const together = new Map<string, { itemIds: string[], sent: number, accepted: number }>()
  for (const signal of signals) {
    const seen = new Set<string>()
    for (const group of signal.groups) {
      const itemIds = [...group].sort()
      const key = itemIds.join('\n')
      if (seen.has(key)) continue
      seen.add(key)
      const row = together.get(key) ?? { itemIds, sent: 0, accepted: 0 }
      if (signal.outcome === 'accepted') row.accepted += 1
      else row.sent += 1
      together.set(key, row)
    }
  }

  const layouts = new Map<string, {
    options: { tier: string, itemIds: string[] }[]
    addOnIds: string[]
    sent: number
    accepted: number
    picked: Map<string, number>
  }>()
  for (const signal of signals) {
    const key = layoutKey(signal)
    const layout = layouts.get(key) ?? {
      options: signal.options.map(option => ({ tier: option.tier, itemIds: [...option.itemIds] })),
      addOnIds: [...signal.addOnIds],
      sent: 0,
      accepted: 0,
      picked: new Map<string, number>(),
    }
    if (signal.outcome === 'accepted') {
      layout.accepted += 1
      if (signal.pickedTier) layout.picked.set(signal.pickedTier, (layout.picked.get(signal.pickedTier) ?? 0) + 1)
    } else {
      layout.sent += 1
    }
    layouts.set(key, layout)
  }

  return {
    together: [...together.values()]
      .map(row => ({ ...row, weight: quoteWeight(row.sent, row.accepted) }))
      .sort(byWeight)
      .slice(0, MAX_TOGETHER),
    layouts: [...layouts.values()]
      .map(layout => ({
        options: layout.options,
        addOnIds: layout.addOnIds,
        sent: layout.sent,
        accepted: layout.accepted,
        weight: quoteWeight(layout.sent, layout.accepted),
        picked: [...layout.picked.entries()]
          .map(([tier, count]) => ({ tier, count }))
          .sort((a, b) => b.count - a.count || a.tier.localeCompare(b.tier)),
      }))
      .sort(byWeight)
      .slice(0, MAX_LAYOUTS),
    signals,
  }
}

/** The quote section of the model prompt. Omits per-quote rows. */
export function briefQuotes(history: QuoteHistory): QuoteBrief | undefined {
  if (!history.together.length && !history.layouts.length) return undefined
  return {
    together: history.together.map(row => ({
      itemIds: row.itemIds,
      sent: row.sent,
      accepted: row.accepted,
      weight: row.weight,
    })),
    layouts: history.layouts.map(layout => ({
      options: layout.options.map(option => ({ tier: option.tier, itemIds: option.itemIds })),
      addOnIds: layout.addOnIds,
      sent: layout.sent,
      accepted: layout.accepted,
      weight: layout.weight,
      picked: layout.picked.map(pick => ({ tier: pick.tier, count: pick.count })),
    })),
  }
}

function overlap(group: string[], want: ReadonlySet<string>): number {
  let n = 0
  for (const id of group) if (want.has(id)) n += 1
  return n
}

/** Counts for one draft. A quote counts as "together" when two or more of the draft's items were on it. */
export function quoteEvidenceFor(draftIds: string[], history: QuoteHistory): DraftQuoteStats | null {
  const want = new Set(draftIds.filter(id => id))
  if (!want.size || !history.signals.length) return null
  let acceptedTogether = 0
  let sentTogether = 0
  const picked = new Map<string, number>()
  for (const signal of history.signals) {
    if (signal.groups.some(group => overlap(group, want) >= 2)) {
      if (signal.outcome === 'accepted') acceptedTogether += 1
      else sentTogether += 1
    }
    if (signal.outcome !== 'accepted' || !signal.pickedTier) continue
    if (!signal.pickedIds.some(id => want.has(id))) continue
    picked.set(signal.pickedTier, (picked.get(signal.pickedTier) ?? 0) + 1)
  }
  let pickedTier = ''
  let pickedCount = 0
  let tied = false
  for (const [tier, count] of picked) {
    if (count > pickedCount) {
      pickedTier = tier
      pickedCount = count
      tied = false
    } else if (count === pickedCount) {
      tied = true
    }
  }
  if (tied) {
    pickedTier = ''
    pickedCount = 0
  }
  if (!acceptedTogether && !sentTogether && !pickedCount) return null
  const stats: DraftQuoteStats = { acceptedTogether, sentTogether }
  if (pickedTier && pickedCount) {
    stats.pickedTier = pickedTier
    stats.pickedCount = pickedCount
  }
  return stats
}
