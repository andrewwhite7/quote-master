import { afterEach, describe, expect, it, vi } from 'vitest'
import { openAiTemplateDrafts } from '../../server/utils/templateDraftAi'
import type { QuoteHistory } from '../../server/utils/templateDraftQuotes'
import {
  DraftError,
  buildBrief,
  draftsFromPatterns,
  estimateCents,
  handleTemplateDrafts,
  materialize,
  pricesMatch,
  rowsToCatalog,
  rowsToItems,
  rowsToJobs,
  type ImportedItem,
  type ImportedJob,
  type TemplateDraftDeps,
} from '../../server/utils/templateDrafts'

const ORG = '11111111-1111-4111-8111-111111111111'
const springs: ImportedItem[] = [
  { id: 's1', name: 'Fake Spring Standard', category: 'Springs', price: 100, hcpId: 'uuid-fake-s1' },
  { id: 's2', name: 'Fake Spring Heavy', category: 'Springs', price: 150.5, hcpId: 'uuid-fake-s2', cost: 20 },
  { id: 's3', name: 'Fake Spring Premium', category: 'Springs', price: 200, hcpId: 'uuid-fake-s3' },
]
const roller: ImportedItem = { id: 'r1', name: 'Fake Roller', category: 'Hardware', price: 12.1, cost: 4.05, hcpId: 'uuid-fake-r1' }
const items = [...springs, roller]
const jobs: ImportedJob[] = [{ id: 'job-fake', itemIds: ['s1', 's2', 's3', 'r1'] }]

function deps(over: Partial<TemplateDraftDeps> = {}): TemplateDraftDeps {
  return {
    authorize: async () => ({ userId: 'user-1', orgId: ORG }),
    configured: () => true,
    loadItems: async (orgId) => {
      expect(orgId).toBe(ORG)
      return items
    },
    loadQuotes: async (orgId) => {
      expect(orgId).toBe(ORG)
      return []
    },
    loadCatalogItems: async (orgId) => {
      expect(orgId).toBe(ORG)
      return []
    },
    loadJobs: async (orgId) => {
      expect(orgId).toBe(ORG)
      return jobs
    },
    takeSlot: async () => 7,
    settle: async () => {},
    analyze: async () => ({ drafts: [] }),
    replaceDrafts: async () => {},
    ...over,
  }
}

describe('imported rows', () => {
  it('keeps only imported items and the exact price number', () => {
    const [kept] = rowsToItems([
      { id: 'hand', hcp_external_id: null, data: { name: 'Typed', price: 5 } },
      { id: 'gone', deleted: true, hcp_external_id: 'x', data: { name: 'Gone', price: 5 } },
      { id: 'bad', hcp_external_id: 'y', data: { name: 'Bad', price: '12.10' } },
      { id: 'r1', hcp_external_id: 'uuid-fake-r1', data: { name: 'Fake Roller', category: 'Hardware', price: roller.price, cost: 4.05 } },
    ])
    expect(kept).toMatchObject({ id: 'r1', price: roller.price, cost: 4.05 })
    expect(kept!.price).toBe(roller.price)
    const catalog = rowsToCatalog([
      { id: 'hand', hcp_external_id: null, data: { name: 'Typed', price: 5 } },
      { id: 'gone', deleted: true, data: { name: 'Gone', price: 5 } },
    ])
    expect(catalog.map(item => item.id)).toEqual(['hand'])
    expect(catalog[0]!.price).toBe(5)
  })

  it('reads imported jobs by catalog id and drops customer names and job prices', () => {
    const parsed = rowsToJobs([
      {
        id: 'job-fake',
        data: {
          source: 'housecall',
          customer: { name: 'Secret Person' },
          items: [
            { catalogId: 'r1', name: 'Wrong', price: 1 },
            { name: 'Fake Spring Standard', price: 1 },
            { catalogId: 'other-company', price: 9 },
          ],
        },
      },
      { id: 'local', data: { source: 'quick-bill', items: [{ catalogId: 'r1' }] } },
    ], items)
    expect(parsed).toEqual([{ id: 'job-fake', itemIds: ['r1', 's1'] }])
    expect(JSON.stringify(parsed)).not.toContain('Secret Person')
    expect(JSON.stringify(buildBrief(items, parsed))).not.toContain('Secret Person')
    expect(buildBrief(items, parsed).items.find(item => item.id === 's2')!.price).toBe('150.5')
    expect(JSON.stringify(buildBrief(items, parsed))).not.toContain('"cost"')
    expect(buildBrief(items, parsed).quotes).toBeUndefined()
  })
})

describe('draft prices', () => {
  it('copies catalog prices and drops invented ids and model prices', () => {
    const drafts = materialize({
      drafts: [
        {
          name: 'Fake spring package',
          category: 'Springs',
          note: 'Three springs for $1.00',
          options: [
            { tier: 'Good', name: 'Standard', itemIds: ['s1'], price: 1 },
            { tier: 'Better', name: 'Heavy', itemIds: ['s2'], price: 999 },
            { tier: 'Best', name: 'Premium', itemIds: ['s3'] },
          ],
          addOnIds: ['r1', 'not-a-real-item'],
        },
        { name: 'Invented package', options: [{ tier: 'Good', name: 'Nope', itemIds: ['missing'], price: 1 }] },
      ],
    }, items, jobs)
    expect(drafts).toHaveLength(1)
    expect(drafts[0]!.template.name).toBe('Fake spring package')
    expect(drafts[0]!.template.options.map(option => option.items[0]!.price)).toEqual([100, 150.5, 200])
    expect(drafts[0]!.template.options[1]!.items[0]!.cost).toBe(20)
    expect(drafts[0]!.template.addOnIds).toEqual(['r1'])
    expect(drafts[0]!.evidence.note).not.toMatch(/\$/)
    expect(drafts[0]!.evidence.items.find(item => item.id === 'r1')!.price).toBe(12.1)
    expect(drafts[0]!.evidence.jobs).toEqual([{ id: 'job-fake', itemIds: ['s1', 's2', 's3', 'r1'] }])
    expect(pricesMatch(drafts, items)).toBe(true)
    expect(JSON.stringify(drafts)).not.toContain('not-a-real-item')
  })

  it('does not call a quotes draft an imported price book when the model leaves the note blank', () => {
    const quoted = items.map(item => ({ ...item, hcpId: '' }))
    const history: QuoteHistory = {
      together: [],
      layouts: [],
      signals: [{
        outcome: 'accepted',
        groups: [['s1', 's2']],
        options: [{ tier: 'Good', itemIds: ['s1', 's2'] }],
        addOnIds: [],
        pickedIds: ['s1', 's2'],
        pickedTier: 'Good',
      }],
    }
    const fromQuotes = materialize({
      drafts: [{ name: 'Springs', options: [{ tier: 'Good', itemIds: ['s1', 's2'] }] }],
    }, quoted, [], history)
    expect(fromQuotes[0]!.evidence.note).toBe("Grouped from this company's quotes.")

    const fromBoth = materialize({
      drafts: [{ name: 'Springs', options: [{ tier: 'Good', itemIds: ['s1', 's2'] }] }],
    }, items, [], history)
    expect(fromBoth[0]!.evidence.note).toBe("Grouped from this company's quotes and price book.")

    const fromBook = materialize({
      drafts: [{ name: 'Springs', options: [{ tier: 'Good', itemIds: ['s1'] }] }],
    }, items, [])
    expect(fromBook[0]!.evidence.note).toBe('Grouped from the imported price book.')
  })

  it('groups a category and attaches a job add-on when the model returns nothing', () => {
    const drafts = draftsFromPatterns(items, jobs)
    expect(drafts).toHaveLength(1)
    expect(drafts[0]!.template.options.map(option => option.items[0]!.price)).toEqual([100, 150.5, 200])
    expect(drafts[0]!.template.addOnIds).toEqual(['r1'])
    expect(drafts[0]!.template.options[0]!.items[0]!.price).toBe(springs[0]!.price)
    expect(pricesMatch(drafts, items)).toBe(true)
  })

  it('rejects a line whose price is not the catalog price', () => {
    const [draft] = draftsFromPatterns(items, [])
    draft!.template.options[0]!.items[0]!.price = 100.01
    expect(pricesMatch([draft!], items)).toBe(false)
  })
})

describe('handleTemplateDrafts', () => {
  it('does not call the model or take a slot when the company has no price book and no quotes', async () => {
    const analyze = vi.fn()
    const takeSlot = vi.fn()
    const loadCatalogItems = vi.fn()
    await expect(handleTemplateDrafts(deps({
      loadItems: async () => [],
      loadQuotes: async () => [],
      loadCatalogItems,
      analyze,
      takeSlot,
    }))).rejects.toMatchObject({ statusCode: 400 })
    expect(analyze).not.toHaveBeenCalled()
    expect(takeSlot).not.toHaveBeenCalled()
    expect(loadCatalogItems).not.toHaveBeenCalled()
  })

  it('does not load the price book or quotes when drafts are not configured', async () => {
    const loadItems = vi.fn()
    const loadQuotes = vi.fn()
    const analyze = vi.fn()
    await expect(handleTemplateDrafts(deps({ configured: () => false, loadItems, loadQuotes, analyze }))).rejects.toMatchObject({ statusCode: 503 })
    expect(loadItems).not.toHaveBeenCalled()
    expect(loadQuotes).not.toHaveBeenCalled()
    expect(analyze).not.toHaveBeenCalled()
  })

  it('does not call the model when the company is over the cap', async () => {
    const analyze = vi.fn()
    await expect(handleTemplateDrafts(deps({ takeSlot: async () => null, analyze }))).rejects.toMatchObject({ statusCode: 429 })
    expect(analyze).not.toHaveBeenCalled()
  })

  it('stores the model draft with catalog prices and logs no names', async () => {
    const stored: unknown[] = []
    const log = vi.fn()
    let brief = ''
    const result = await handleTemplateDrafts(deps({
      analyze: async (input) => {
        brief = JSON.stringify(input)
        return {
          drafts: [{
            name: 'Fake spring package',
            note: 'Three spring options plus a roller add-on',
            options: springs.map(item => ({ tier: 'Good', name: item.name, itemIds: [item.id], price: 1 })),
            addOnIds: ['r1'],
          }],
          usage: { inputTokens: 1_000_000, outputTokens: 0 },
        }
      },
      replaceDrafts: async (_org, _user, drafts) => { stored.push(...drafts) },
      settle: async (_slot, _org, cents) => { expect(cents).toBe(15) },
      log,
    }))
    expect(result).toEqual({ created: 1 })
    expect(brief).toContain('"price":"150.5"')
    expect(brief).not.toContain('Secret')
    const draft = stored[0] as { template: { options: { items: { price: number }[] }[] } }
    expect(draft.template.options.map(option => option.items[0]!.price)).toEqual([100, 150.5, 200])
    expect(log.mock.calls.flat().join(' ')).not.toContain('Fake Spring')
    expect(log.mock.calls.flat().join(' ')).not.toContain('150.5')
  })

  it('uses the pattern fallback when the model returns nothing usable', async () => {
    const stored: { template: { addOnIds: string[], options: { items: { price: number }[] }[] } }[] = []
    const result = await handleTemplateDrafts(deps({
      analyze: async () => ({ drafts: [{ name: 'Invented', options: [{ itemIds: ['missing'], price: 1 }] }] }),
      replaceDrafts: async (_org, _user, drafts) => { stored.push(...drafts) },
    }))
    expect(result.created).toBe(1)
    expect(stored[0]!.template.addOnIds).toEqual(['r1'])
    expect(stored[0]!.template.options.map(option => option.items[0]!.price)).toEqual([100, 150.5, 200])
  })
})

describe('spend estimate', () => {
  it('counts at least one cent and caps one call', () => {
    expect(estimateCents()).toBe(1)
    expect(estimateCents({ inputTokens: 1_000_000, outputTokens: 0 })).toBe(15)
    expect(estimateCents({ inputTokens: 10_000_000_000, outputTokens: 0 })).toBe(50)
    expect(estimateCents({ inputTokens: Number.NaN, outputTokens: 1 })).toBe(1)
  })
})

describe('OpenAI draft client', () => {
  const KEY = 'sk-test-template-drafts-not-real'

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    delete process.env.TEMPLATE_DRAFTS_OPENAI_KEY
    delete process.env.TEMPLATE_DRAFTS_API_BASE
    delete process.env.OPENAI_API_KEY
  })

  it('posts the brief to the configured host and does not return the key', async () => {
    process.env.TEMPLATE_DRAFTS_OPENAI_KEY = KEY
    process.env.TEMPLATE_DRAFTS_API_BASE = 'http://127.0.0.1:9'
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ drafts: [{ name: 'Fake', options: [{ itemIds: ['s1'] }] }] }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 4 },
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const brief = buildBrief(items, jobs)
    const out = await openAiTemplateDrafts(brief)
    expect(out.drafts[0]).toMatchObject({ name: 'Fake' })
    expect(out.usage).toEqual({ inputTokens: 10, outputTokens: 4 })
    expect(JSON.stringify(out)).not.toContain(KEY)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:9/v1/chat/completions')
    const posted = JSON.parse(String(init.body)) as { messages: { content: string }[] }
    expect(posted.messages[1]!.content).toBe(JSON.stringify(brief))
    expect(posted.messages[0]!.content).toContain('Use only item ids')
    expect(posted.messages[0]!.content).toContain('one accepted quote counts as three sent quotes')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe(`Bearer ${KEY}`)
  })

  it('hides the key when the provider fails', async () => {
    process.env.OPENAI_API_KEY = KEY
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`nope ${KEY}`, { status: 401 })))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = await openAiTemplateDrafts(buildBrief(items, [])).then(() => null, (error: DraftError) => error)
    expect(err?.statusCode).toBe(502)
    expect(err?.message).not.toContain(KEY)
  })
})
