import { describe, expect, it } from 'vitest'
import { decodeQuote, encodeQuote, toShared } from '../../app/utils/share'
import type { Quote, Settings } from '../../app/utils/types'

const settings = {
  businessName: 'UI Company', phone: '469-555-0100', email: '', website: '', license: '',
  validDays: 30, terms: '', preparedBy: '', rating: '', reviewCount: '',
  presentOrder: 'high-low', nextNumber: 2, nextInvoiceNumber: 1, showMargins: false,
} as Settings

function quote(showItems: boolean): Quote {
  return {
    id: 'q1', number: 10, status: 'draft', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    customer: { name: 'Casey', phone: '', email: '', address: '' },
    title: 'Springs', note: '',
    options: [{
      id: 'o1', tier: 'Good', name: 'Standard', features: [],
      items: [{ id: 'i1', name: 'LiftMaster spring', qty: 1, price: 799 }],
    }],
    addOns: [{ id: 'a1', name: 'Tune-up', price: 79, selected: false }],
    showItems,
  }
}

/** An old /view hash: the shared quote, prices included, compressed the same way. */
async function legacyHash(showItems: boolean) {
  const json = new TextEncoder().encode(JSON.stringify(toShared(quote(showItems), settings)))
  const bytes = new Uint8Array(await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

describe('/view quote hash', () => {
  it('does not carry line prices when the breakdown is off, and keeps the option total', async () => {
    const encoded = await encodeQuote(quote(false), settings)
    const raw = await rawShared(encoded)
    expect(raw.si).toBe(false)
    expect(JSON.stringify(raw.o)).not.toContain('"price"')
    expect(raw.o[0]?.total).toBe(799)
    const decoded = await decodeQuote(encoded)
    expect(decoded.o[0]?.items[0]).not.toHaveProperty('price')
    expect(decoded.o[0]?.total).toBe(799)
    expect(decoded.a[0]?.price).toBe(79)
    expect(JSON.stringify(decoded.o)).not.toContain('"price"')
  })

  it('strips line prices from an older hash that still has them', async () => {
    const decoded = await decodeQuote(await legacyHash(false))
    expect(decoded.o[0]?.items[0]).not.toHaveProperty('price')
    expect(decoded.o[0]?.total).toBe(799)
  })

  it('keeps line prices when the breakdown is on', async () => {
    const decoded = await decodeQuote(await encodeQuote(quote(true), settings))
    expect(decoded.o[0]?.items[0]).toMatchObject({ price: 799 })
  })

  it('leaves line prices out of the offline /view hash when the quote has no breakdown flag', async () => {
    const bare = quote(false)
    delete (bare as { showItems?: boolean }).showItems
    const raw = await rawShared(await encodeQuote(bare, settings))
    expect(raw.si).toBeUndefined()
    expect(raw.o[0]?.total).toBe(799)
    expect(JSON.stringify(raw.o)).not.toContain('"price"')
    expect(raw.a[0]?.price).toBe(79)
  })
})

/** Inflate a /view hash without the decode-time strip, so a leak in the hash itself shows up. */
async function rawShared(hash: string) {
  const b = atob(hash.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = Uint8Array.from(b, (c) => c.charCodeAt(0))
  const out = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer())
  return JSON.parse(new TextDecoder().decode(out)) as { si?: boolean, o: Array<{ total?: number, items: Array<Record<string, unknown>> }>, a: Array<{ price?: number }> }
}
