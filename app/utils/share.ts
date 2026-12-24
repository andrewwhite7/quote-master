import { hasDiscount } from '../../shared/utils/linePricing'
import { financingPreviewFields } from './financing'
import { publicCustomerQuote } from './estimatePresent'
import type { Quote, Settings, SharedQuote } from './types'

// A shared quote travels entirely inside the link, after the '#'. The part
// after '#' is never sent to any server, so the quote doesn't need a database
// and isn't logged anywhere. Costs and customer phone/email are stripped first.
//
// Because the content is in the link, a customer could edit it. That doesn't
// matter for approvals: the approval text includes the quote number, and your
// copy on this device is the record you check it against.

const toB64Url = (bytes: Uint8Array) => {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const fromB64Url = (str: string) => {
  const b = atob(str.replace(/-/g, '+').replace(/_/g, '/'))
  return Uint8Array.from(b, (c) => c.charCodeAt(0))
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream)
  return new Uint8Array(await new Response(out).arrayBuffer())
}

export function toShared(q: Quote, b: Settings): SharedQuote {
  const options = Array.isArray(q.options) ? q.options : []
  const addOns = Array.isArray(q.addOns) ? q.addOns : []
  return {
    v: 1,
    n: q.number,
    d: q.createdAt,
    c: { name: q.customer?.name ?? '', address: q.customer?.address ?? '' },
    t: q.title ?? '',
    note: q.note ?? '',
    si: hasDiscount(options) ? false : q.showItems,
    o: options.filter((o) => o && typeof o === 'object').map(({ items, addedBy: _by, ...o }) => ({
      ...o,
      features: Array.isArray(o.features) ? o.features : [],
      items: (Array.isArray(items) ? items : []).filter((i) => i && typeof i === 'object').map(({ name, description, qty, price, discount }) => ({ name, description, qty, price, ...(discount ? { discount } : {}) })),
    })),
    a: addOns.filter((a) => a && typeof a === 'object').map(({ cost: _c, addedBy: _by, catalogId: _cat, variantId: _v, ...a }) => a),
    b: {
      businessName: b.businessName, phone: b.phone, email: b.email, website: b.website,
      license: b.license, validDays: b.validDays, terms: b.terms,
      preparedBy: b.preparedBy, rating: b.rating, reviewCount: b.reviewCount, presentOrder: b.presentOrder,
      brand: b.brand, logo: b.logo,
    },
  }
}

export async function encodeQuote(q: Quote, b: Settings) {
  // /view carries the quote in the hash. With the breakdown off, that hash
  // must not include per-line prices. The option total stays.
  const json = new TextEncoder().encode(JSON.stringify(publicCustomerQuote({ ...toShared(q, b), ...financingPreviewFields(b) })))
  return toB64Url(await pipe(json, new CompressionStream('deflate-raw')))
}

export async function decodeQuote(hash: string): Promise<SharedQuote> {
  const bytes = await pipe(fromB64Url(hash), new DecompressionStream('deflate-raw'))
  // Older hashes were encoded with line prices still in them.
  return publicCustomerQuote(JSON.parse(new TextDecoder().decode(bytes)) as SharedQuote)
}
