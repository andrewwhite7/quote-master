import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureTerminalLocation } from '../../server/utils/terminalPay'

const ORG = '11111111-1111-4111-8111-111111111111'
let stored: string | null
const retrieve = vi.fn()
const create = vi.fn()
const updates: Array<{ id: string | null }> = []

beforeEach(() => {
  stored = 'tml_old'
  updates.length = 0
  retrieve.mockReset().mockResolvedValue({ id: 'tml_old', deleted: true, display_name: 'Old' })
  create.mockReset().mockResolvedValue({ id: 'tml_new', display_name: 'Summit Garage Doors' })
  vi.stubGlobal('stripeForOrg', async () => ({
    client: {
      terminal: { locations: { retrieve, create } },
      accounts: { retrieve: async () => ({ company: { address: { line1: '1 Main', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } } }) },
    },
    stripeAccount: 'acct_shop',
  }))
  vi.stubGlobal('getOrg', async () => ({ business: 'Summit Garage Doors' }))
  vi.stubGlobal('acct', (o: { stripeAccount?: string }, extra = {}) => o.stripeAccount ? { ...extra, stripeAccount: o.stripeAccount } : extra)
  vi.stubGlobal('createError', (e: unknown) => e)
  vi.stubGlobal('adminClient', () => ({
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        update: (patch: { stripe_terminal_location_id: string }) => {
          updates.push({ id: patch.stripe_terminal_location_id })
          chain._patch = patch.stripe_terminal_location_id
          return chain
        },
        eq: (col: string, value: string) => {
          if (col === 'stripe_terminal_location_id') chain._expect = value
          return chain
        },
        is: () => { chain._expect = null; return chain },
        maybeSingle: async () => {
          if (chain._patch) {
            if (stored === chain._expect) {
              stored = chain._patch as string
              return { data: { stripe_terminal_location_id: stored } }
            }
            return { data: null }
          }
          return { data: { stripe_terminal_location_id: stored, name: 'Shop', settings: {} } }
        },
      }
      return chain
    },
  }))
})
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })

describe('ensureTerminalLocation', () => {
  it('replaces a deleted location instead of returning the dead id', async () => {
    const loc = await ensureTerminalLocation(ORG)
    expect(loc.locationId).toBe('tml_new')
    expect(stored).toBe('tml_new')
    expect(create).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ idempotencyKey: expect.stringContaining('tml_old') }))
  })
})
