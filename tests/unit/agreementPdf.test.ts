import { inflateSync } from 'node:zlib'
import { createError } from 'h3'
import { beforeAll, describe, expect, it } from 'vitest'
import type { QuoteData } from '../../server/utils/agreement'

// agreement.ts calls Nuxt's createError. Unit tests run outside that auto-import.
;(globalThis as { createError?: typeof createError }).createError = createError

let buildAgreementPdf: typeof import('../../server/utils/agreement').buildAgreementPdf

beforeAll(async () => {
  ;({ buildAgreementPdf } = await import('../../server/utils/agreement'))
})

const approval = {
  optionId: 'o1',
  addOnIds: ['extra', 'blank'],
  total: 36,
  signedName: 'Casey Buyer',
  at: '2026-12-01T18:00:00.000Z',
  via: 'link' as const,
  consent: 'I agree to sign electronically.',
}

function quote(flag: boolean): QuoteData {
  return {
    number: 1370,
    title: 'Spring replacement',
    showItems: flag,
    customer: { name: 'Casey Buyer', address: '1 Oak Street' },
    options: [{
      id: 'o1',
      tier: 'Better',
      name: 'LiftMaster belt',
      warranty: '5-year spring warranty',
      features: ['Quiet drive'],
      items: [
        { name: 'LiftMaster spring', qty: 1, price: 10 },
        { name: 'Labor', qty: 3, price: 7 },
      ],
    }],
    addOns: [
      { id: 'extra', name: 'Haul away', price: 5 },
      { id: 'blank', name: 'No price extra', price: Number.NaN },
    ],
    approval,
  }
}

function decodeHex(hex: string): string {
  let out = ''
  for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16))
  return out
}

/** Text operators from the agreement PDF, inflated and hex-decoded. */
function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes)
  const chunks: string[] = []
  let from = 0
  const source = raw.toString('latin1')
  while (from < source.length) {
    const at = source.indexOf('stream', from)
    if (at < 0) break
    let start = at + 'stream'.length
    if (source[start] === '\r') start++
    if (source[start] === '\n') start++
    const end = source.indexOf('endstream', start)
    if (end < 0) break
    const body = raw.subarray(start, end)
    for (const slice of [body, body.subarray(0, Math.max(0, body.length - 1)), body.subarray(0, Math.max(0, body.length - 2))]) {
      try {
        chunks.push(inflateSync(slice).toString('latin1'))
        break
      } catch { /* try the next cut */ }
    }
    from = end + 'endstream'.length
  }
  return chunks.flatMap((chunk) => [...chunk.matchAll(/<([0-9A-Fa-f]+)> Tj/g)].map((m) => decodeHex(m[1]!))).join('\n')
}

async function pdf(flag: boolean) {
  const bytes = await buildAgreementPdf({
    business: 'UI Company',
    settings: { terms: 'Pay when the work is done.' },
    quote: quote(flag),
  })
  return pdfText(bytes)
}

describe('buildAgreementPdf', () => {
  it('prints line prices only when the breakdown flag is on, and keeps the rest of the wording', async () => {
    const on = await pdf(true)
    const off = await pdf(false)
    for (const text of [on, off]) {
      expect(text).toContain('LiftMaster belt')
      expect(text).toContain('LiftMaster spring')
      expect(text).toContain('Labor  x 3')
      expect(text).toContain('Quiet drive')
      expect(text).toContain('Extra: Haul away')
      expect(text).toContain('Extra: No price extra')
      expect(text).toContain('$5.00')
      expect(text).toContain('Total approved')
      expect(text).toContain('$36.00')
      expect(text).not.toContain('NaN')
    }
    expect(on).toContain('$10.00')
    expect(on).toContain('$21.00')
    expect(off).not.toContain('$10.00')
    expect(off).not.toContain('$21.00')
    const withoutLinePrices = (s: string) => s.split('\n').filter((line) => line !== '$10.00' && line !== '$21.00').join('\n')
    expect(withoutLinePrices(on)).toBe(withoutLinePrices(off))
  })

  it('does not change the signed PDF when showItems is toggled after approval', async () => {
    const seenOff = { ...quote(true), approval: { ...approval, showItems: false } }
    const flippedOn = { ...seenOff, showItems: true }
    const first = await buildAgreementPdf({ business: 'UI Company', settings: { terms: 'Pay when the work is done.' }, quote: seenOff })
    const after = await buildAgreementPdf({ business: 'UI Company', settings: { terms: 'Pay when the work is done.' }, quote: flippedOn })
    expect(pdfText(first)).toBe(pdfText(after))
    expect(pdfText(after)).not.toContain('$10.00')
    expect(pdfText(after)).not.toContain('$21.00')

    const seenOn = { ...quote(false), approval: { ...approval, showItems: true } }
    const flippedOff = { ...seenOn, showItems: false }
    const priced = await buildAgreementPdf({ business: 'UI Company', settings: { terms: 'Pay when the work is done.' }, quote: seenOn })
    const stillPriced = await buildAgreementPdf({ business: 'UI Company', settings: { terms: 'Pay when the work is done.' }, quote: flippedOff })
    expect(pdfText(priced)).toBe(pdfText(stillPriced))
    expect(pdfText(stillPriced)).toContain('$10.00')
    expect(pdfText(stillPriced)).toContain('$21.00')
  })

  it('uses the current flag when an older approval did not record one', async () => {
    const legacy = await pdf(true)
    expect(legacy).toContain('$10.00')
    const legacyOff = await pdf(false)
    expect(legacyOff).not.toContain('$10.00')
  })

  it('treats the shared-link si flag the same way', async () => {
    const bytes = await buildAgreementPdf({
      business: 'UI Company',
      settings: {},
      quote: { ...quote(false), showItems: undefined, si: true },
    })
    expect(pdfText(bytes)).toContain('$10.00')
  })
})
