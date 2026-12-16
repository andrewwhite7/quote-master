import { afterEach, describe, expect, it, vi } from 'vitest'
import { openAiTemplateDrafts } from '../../server/utils/templateDraftAi'
import {
  buildBrief,
  draftsFromPatterns,
  handleTemplateDrafts,
  materialize,
  type ImportedItem,
  type TemplateDraftDeps,
} from '../../server/utils/templateDrafts'
import {
  ACCEPTED_WEIGHT,
  SENT_WEIGHT,
  aggregateQuoteHistory,
  quoteEvidenceFor,
  type QuoteHistoryRow,
} from '../../server/utils/templateDraftQuotes'

const ORG = '11111111-1111-4111-8111-111111111111'
const OTHER = '22222222-2222-4222-8222-222222222222'

const items: ImportedItem[] = [
  { id: 's1', name: 'Fake Spring Standard', category: 'Springs', price: 100, hcpId: '' },
  { id: 's2', name: 'Fake Spring Heavy', category: 'Springs', price: 150.5, cost: 20, hcpId: '' },
  { id: 's3', name: 'Fake Spring Premium', category: 'Springs', price: 200, hcpId: '' },
  { id: 'r1', name: 'Fake Roller', category: 'Hardware', price: 12.1, cost: 4.05, hcpId: '' },
]
const allowed = new Set(items.map(item => item.id))

const POISON = [
  'Secret Person',
  '555-0199',
  'secret@example.test',
  '9 Secret Lane',
  'Secret note about the dog',
  'Signed Secret Person',
  'quote-secret-person',
  'Other Company Secret',
  'gone-item',
  '99999',
]

function line(catalogId: string) {
  return {
    id: `line-${catalogId}`,
    catalogId,
    name: 'Secret Person line',
    description: 'Secret note about the dog',
    qty: 1,
    price: 99999,
  }
}

function quote(over: {
  orgId?: string
  id?: string
  status?: string
  picked?: string
  deleted?: boolean
  customer?: string
  options?: unknown
  addOns?: unknown
}): QuoteHistoryRow {
  const customer = over.customer ?? 'Secret Person'
  return {
    id: over.id ?? 'quote-secret-person',
    orgId: over.orgId ?? ORG,
    deleted: over.deleted,
    data: {
      status: over.status ?? 'approved',
      title: `${customer} springs`,
      note: 'Secret note about the dog',
      customer: { name: customer, phone: '555-0199', email: 'secret@example.test', address: '9 Secret Lane' },
      options: over.options ?? [
        { id: 'opt-g', tier: 'Good', name: `${customer} standard`, features: ['Call 555-0199'], items: [line('s1'), line('gone-item')] },
        { id: 'opt-b', tier: 'Better', name: `${customer} heavy`, items: [line('s2')] },
        { id: 'opt-t', tier: 'Best', name: `${customer} premium`, items: [line('s3')] },
      ],
      addOns: over.addOns ?? [{ id: 'ao-r', catalogId: 'r1', name: `${customer} roller`, price: 99999, selected: true }],
      approval: over.picked
        ? { optionId: over.picked, addOnIds: ['ao-r'], total: 99999, signedName: 'Signed Secret Person' }
        : undefined,
    },
  }
}

function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach(item => keysOf(item, out))
  else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      out.add(key)
      keysOf(child, out)
    }
  }
  return out
}

function assertNoPoison(payload: unknown) {
  const text = JSON.stringify(payload)
  for (const poison of POISON) expect(text).not.toContain(poison)
  expect(text).not.toContain(OTHER)
}

describe('quote history aggregation', () => {
  it('keeps another company out, drops drafts and declined quotes, and counts seven accepted quotes', () => {
    const rows: QuoteHistoryRow[] = [
      ...Array.from({ length: 7 }, (_, index) => quote({ id: `mine-${index}`, picked: 'opt-b' })),
      ...Array.from({ length: 2 }, (_, index) => quote({ id: `sent-${index}`, status: 'sent' })),
      quote({ id: 'draft', status: 'draft', picked: 'opt-b' }),
      quote({ id: 'declined', status: 'declined', picked: 'opt-b' }),
      quote({ id: 'deleted', deleted: true, picked: 'opt-b' }),
      quote({ id: 'unknown-only', options: [{ id: 'opt-x', tier: 'Good', items: [line('gone-item')] }], addOns: [], picked: 'opt-x' }),
      ...Array.from({ length: 7 }, (_, index) => quote({
        id: `theirs-${index}`,
        orgId: OTHER,
        customer: 'Other Company Secret',
        picked: 'opt-b',
      })),
    ]
    const history = aggregateQuoteHistory(rows, ORG, allowed)
    expect(history.layouts).toHaveLength(1)
    expect(history.layouts[0]).toMatchObject({
      accepted: 7,
      sent: 2,
      weight: 7 * ACCEPTED_WEIGHT + 2 * SENT_WEIGHT,
      picked: [{ tier: 'Better', count: 7 }],
    })
    expect(history.layouts[0]!.options.map(option => option.itemIds)).toEqual([['s1'], ['s2'], ['s3']])
    expect(history.layouts[0]!.addOnIds).toEqual(['r1'])
    const sold = history.together.find(row => row.itemIds.join() === 'r1,s2')
    expect(sold).toMatchObject({ accepted: 7, sent: 2, weight: 7 * ACCEPTED_WEIGHT + 2 * SENT_WEIGHT })
    expect(history.signals).toHaveLength(9)

    const brief = buildBrief(items, [], history)
    assertNoPoison(brief)
    expect(JSON.stringify(brief.quotes)).not.toContain('Secret')
    expect([...keysOf(brief.quotes)].sort()).toEqual(
      ['accepted', 'addOnIds', 'count', 'itemIds', 'layouts', 'options', 'picked', 'sent', 'tier', 'together', 'weight'].sort(),
    )
    const stats = quoteEvidenceFor(['s1', 's2', 's3', 'r1'], history)
    expect(stats).toMatchObject({ acceptedTogether: 7, sentTogether: 2, pickedTier: 'Better', pickedCount: 7 })

    const drafts = materialize({
      drafts: [{
        name: 'Fake spring package',
        note: 'Grouped for $1.00',
        options: [
          { tier: 'Good', itemIds: ['s1'], price: 1 },
          { tier: 'Better', itemIds: ['s2'], price: 99999 },
          { tier: 'Best', itemIds: ['s3'], price: 1 },
        ],
        addOnIds: ['r1', 'gone-item'],
      }],
    }, items, [], history)
    expect(drafts[0]!.template.options.map(option => option.items[0]!.price)).toEqual([100, 150.5, 200])
    expect(drafts[0]!.template.addOnIds).toEqual(['r1'])
    expect(drafts[0]!.evidence.quotes).toMatchObject({ acceptedTogether: 7, sentTogether: 2, pickedTier: 'Better', pickedCount: 7 })
    expect(drafts[0]!.evidence.items.find(item => item.id === 'r1')!.price).toBe(12.1)
    assertNoPoison(drafts)
  })

  it('weights one accepted quote above two sent quotes and ignores the other company', () => {
    expect(ACCEPTED_WEIGHT).toBeGreaterThan(SENT_WEIGHT)
    const accepted = quote({
      id: 'accepted-one',
      picked: 'opt-b',
      options: [
        { id: 'opt-g', tier: 'Good', name: 'Secret Person', items: [line('s1')] },
        { id: 'opt-b', tier: 'Better', name: 'Secret Person', items: [line('s2')] },
      ],
    })
    const sent = quote({
      id: 'sent-pair',
      status: 'sent',
      options: [{ id: 'opt-g', tier: 'Good', name: 'Secret Person', items: [line('s1')] }],
    })
    const leaked = Array.from({ length: 9 }, (_, index) => quote({
      id: `leak-${index}`,
      orgId: OTHER,
      customer: 'Other Company Secret',
      status: 'sent',
      options: [{ id: 'opt-g', tier: 'Good', items: [line('s1')] }],
    }))
    const history = aggregateQuoteHistory([accepted, sent, { ...sent, id: 'sent-pair-2' }, ...leaked], ORG, allowed)
    expect(history.together.map(row => ({ itemIds: row.itemIds, sent: row.sent, accepted: row.accepted, weight: row.weight }))).toEqual([
      { itemIds: ['r1', 's2'], sent: 0, accepted: 1, weight: ACCEPTED_WEIGHT },
      { itemIds: ['r1', 's1'], sent: 2, accepted: 0, weight: 2 * SENT_WEIGHT },
    ])
    expect(history.together[0]!.weight).toBeGreaterThan(history.together[1]!.weight)
    expect(history.layouts[0]!.accepted).toBe(1)
    expect(history.layouts[1]!.sent).toBe(2)
    expect(history.layouts[1]!.accepted).toBe(0)

    const brief = buildBrief(items, [], history)
    assertNoPoison(brief)
    expect(brief.quotes?.together[0]!.weight).toBe(ACCEPTED_WEIGHT)

    const drafts = draftsFromPatterns(items, [], history)
    expect(drafts[0]!.template.options.map(option => option.items.map(lineItem => lineItem.catalogId))).toEqual([['s1'], ['s2']])
    expect(drafts[0]!.template.options[1]!.items[0]!.price).toBe(150.5)
    expect(drafts[0]!.template.options[1]!.items[0]!.cost).toBe(20)
    expect(drafts[0]!.template.addOnIds).toEqual(['r1'])
    expect(JSON.stringify(drafts)).not.toContain('99999')
    expect(JSON.stringify(drafts)).not.toContain('Secret')
  })

  it('reads the narrow columns the route selects and still omits customer fields', () => {
    const row: QuoteHistoryRow = {
      id: 'quote-secret-person',
      org_id: ORG,
      status: 'approved',
      options: [
        { id: 'opt-g', tier: 'Good', name: 'Secret Person', items: [line('s1')] },
        { id: 'opt-b', tier: 'Better', name: 'Secret Person', items: [line('s2')] },
      ],
      add_ons: [{ id: 'ao-r', catalogId: 'r1', name: 'Secret Person roller', price: 99999, selected: false }],
      picked: 'opt-b',
      picked_addons: ['ao-r'],
      data: {
        customer: { name: 'Secret Person', phone: '555-0199', email: 'secret@example.test', address: '9 Secret Lane' },
        note: 'Secret note about the dog',
        title: 'Secret Person springs',
      },
    }
    const history = aggregateQuoteHistory([row], ORG, allowed)
    expect(history.layouts[0]).toMatchObject({ accepted: 1, sent: 0, weight: ACCEPTED_WEIGHT })
    expect(history.together[0]).toMatchObject({ itemIds: ['r1', 's2'], accepted: 1 })
    const brief = buildBrief(items, [], history)
    assertNoPoison(brief)
    expect(brief.items.find(item => item.id === 's2')!.price).toBe('150.5')
  })
})

describe('quote history reaches the model without customer details', () => {
  const KEY = 'sk-test-template-drafts-not-real'

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete process.env.TEMPLATE_DRAFTS_OPENAI_KEY
    delete process.env.TEMPLATE_DRAFTS_API_BASE
  })

  it('posts counts, tiers, and outcomes, and a quotes-only company still uses catalog prices', async () => {
    const history = aggregateQuoteHistory([
      quote({ picked: 'opt-b' }),
      quote({ id: 'other', orgId: OTHER, customer: 'Other Company Secret', picked: 'opt-b' }),
    ], ORG, allowed)
    const brief = buildBrief(items, [], history)
    process.env.TEMPLATE_DRAFTS_OPENAI_KEY = KEY
    process.env.TEMPLATE_DRAFTS_API_BASE = 'http://127.0.0.1:9'
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"drafts":[]}' } }],
      usage: { prompt_tokens: 4, completion_tokens: 1 },
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await openAiTemplateDrafts(brief)
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const body = String(init.body)
    for (const poison of POISON) expect(body).not.toContain(poison)
    expect(body).not.toContain(OTHER)
    expect(body).not.toContain(KEY)
    const posted = JSON.parse(body) as { messages: { role: string, content: string }[] }
    expect(posted.messages[0]!.content).toContain('Use only item ids')
    expect(posted.messages[1]!.content).toBe(JSON.stringify(brief))
    const sentBrief = JSON.parse(posted.messages[1]!.content) as { quotes: { layouts: { accepted: number, weight: number }[] } }
    expect(sentBrief.quotes.layouts[0]!.accepted).toBe(1)
    expect(sentBrief.quotes.layouts[0]!.weight).toBe(ACCEPTED_WEIGHT)

    const stored: { template: { options: { items: { price: number, cost?: number }[] }[] }, evidence: { quotes?: { acceptedTogether: number } } }[] = []
    const analyze = vi.fn(async () => ({ drafts: [] }))
    const deps: TemplateDraftDeps = {
      authorize: async () => ({ userId: 'user-1', orgId: ORG }),
      configured: () => true,
      loadItems: async () => [],
      loadQuotes: async (orgId) => {
        expect(orgId).toBe(ORG)
        return [
          quote({ picked: 'opt-b' }),
          quote({ id: 'other', orgId: OTHER, customer: 'Other Company Secret', picked: 'opt-b' }),
        ]
      },
      loadCatalogItems: async (orgId, ids) => {
        expect(orgId).toBe(ORG)
        expect(ids).toEqual(expect.arrayContaining(['s1', 's2', 's3', 'r1']))
        return items.filter(item => ids.includes(item.id))
      },
      loadJobs: async () => [],
      takeSlot: async () => 3,
      settle: async () => {},
      analyze,
      replaceDrafts: async (_org, _user, drafts) => { stored.push(...drafts) },
    }
    const result = await handleTemplateDrafts(deps)
    expect(result).toEqual({ created: 1 })
    const sent = analyze.mock.calls[0]![0]
    assertNoPoison(sent)
    expect(sent.quotes.layouts[0].accepted).toBe(1)
    expect(stored[0]!.template.options.map(option => option.items[0]!.price)).toEqual([100, 150.5, 200])
    expect(stored[0]!.template.options[1]!.items[0]!.cost).toBe(20)
    expect(stored[0]!.evidence.quotes?.acceptedTogether).toBe(1)
    expect(JSON.stringify(stored)).not.toContain('99999')
  })

  it('does not call the model when the company is over the cap, even if it has quotes', async () => {
    const analyze = vi.fn()
    await expect(handleTemplateDrafts({
      authorize: async () => ({ userId: 'user-1', orgId: ORG }),
      configured: () => true,
      loadItems: async () => items,
      loadQuotes: async () => [quote({ picked: 'opt-b' })],
      loadCatalogItems: async () => [],
      loadJobs: async () => [],
      takeSlot: async () => null,
      settle: async () => {},
      analyze,
      replaceDrafts: async () => {},
    })).rejects.toMatchObject({ statusCode: 429 })
    expect(analyze).not.toHaveBeenCalled()
  })
})
