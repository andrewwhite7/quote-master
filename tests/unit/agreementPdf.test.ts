import { inflateSync } from 'node:zlib'
import { createError } from 'h3'
import { beforeAll, describe, expect, it } from 'vitest'
import type { QuoteData } from '../../server/utils/agreement'
import { keepSignedAgreement, quoteFrozenForAgreement, renderAgreementPdf, resolveSignedPdf, type StoredObjectError } from '../../server/utils/agreement'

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

  it('prints no line prices when an older approval and the quote have no breakdown flag', async () => {
    const legacy = quote(false)
    delete (legacy as { showItems?: boolean }).showItems
    delete (legacy as { si?: boolean }).si
    const text = pdfText(await buildAgreementPdf({ business: 'UI Company', settings: {}, quote: legacy }))
    expect(text).not.toContain('$10.00')
    expect(text).not.toContain('$21.00')
    expect(text).toContain('LiftMaster spring')
    expect(text).toContain('Warranty: 5-year spring warranty')
    expect(text).toContain('$36.00')
    expect(text).not.toContain('NaN')
  })

  it('keeps manufacturer names in the option, features, warranty, and extras', async () => {
    const text = pdfText(await buildAgreementPdf({
      business: 'UI Company',
      settings: {},
      quote: {
        number: 42,
        title: 'Opener',
        showItems: false,
        customer: { name: 'Casey Buyer' },
        options: [{
          id: 'o1',
          tier: 'Best',
          name: 'Chamberlain belt drive',
          warranty: 'Lifetime DuraMaster spring warranty',
          features: ['Quiet LiftMaster rail', '5-year spring warranty'],
          items: [{ name: 'Chamberlain opener', qty: 1, price: 10 }],
        }],
        addOns: [{ id: 'extra', name: 'LiftMaster battery backup', price: 15 }],
        approval: { ...approval, addOnIds: ['extra'], total: 25, showItems: false },
      },
    }))
    expect(text).toContain('Chamberlain belt drive')
    expect(text).toContain('Chamberlain opener')
    expect(text).toContain('Warranty: Lifetime DuraMaster spring warranty')
    expect(text).toContain('Quiet LiftMaster rail')
    expect(text).not.toContain('5-year spring warranty')
    expect(text).toContain('Extra: LiftMaster battery backup')
    expect(text).toContain('$15.00')
    expect(text).not.toContain('$10.00')
  })

  it('does not print a line price that was never a number', async () => {
    const text = pdfText(await buildAgreementPdf({
      business: 'UI Company',
      settings: {},
      quote: {
        ...quote(true),
        options: [{
          ...quote(true).options![0]!,
          items: [{ name: 'Unpriced line', qty: 1, price: Number.NaN }],
        }],
        approval: { ...approval, showItems: true },
      },
    }))
    expect(text).toContain('Unpriced line')
    expect(text).not.toContain('NaN')
    expect(text).not.toContain('$0.00')
  })

  it('caps line labels and extras at 90 characters', async () => {
    const line = `${'L'.repeat(90)}LINE-TAIL`
    const extraName = `${'E'.repeat(83)}EXTRA-TAIL`
    const text = pdfText(await buildAgreementPdf({
      business: 'UI Company',
      settings: {},
      quote: {
        number: 7,
        showItems: true,
        options: [{ id: 'o1', name: 'Job', items: [{ name: line, qty: 1, price: 10 }] }],
        addOns: [{ id: 'x', name: extraName, price: 5 }],
        approval: { ...approval, addOnIds: ['x'], showItems: true },
      },
    }))
    expect(text).toContain('L'.repeat(90))
    expect(text).not.toContain('L'.repeat(91))
    expect(text).not.toContain('LINE-TAIL')
    expect(text).toContain(`Extra: ${'E'.repeat(83)}`)
    expect(text).not.toContain('E'.repeat(84))
    expect(text).not.toContain('EXTRA-TAIL')
  })
})

function memoryBucket(handlers: {
  download: () => Promise<{ data: Blob | null, error: StoredObjectError | null }>
  upload: (path: string, body: Uint8Array, options: { contentType: 'application/pdf', upsert: false }) => Promise<{ error: StoredObjectError | null }>
}) {
  return handlers
}

function snapshotOf(q: QuoteData, si = q.showItems === true) {
  return {
    n: q.number,
    t: q.title ?? '',
    note: q.note ?? '',
    d: q.createdAt,
    si,
    c: { name: q.customer?.name ?? '', address: q.customer?.address ?? '' },
    o: (q.options ?? []).map((o) => ({
      id: o.id,
      tier: o.tier,
      name: o.name,
      warranty: o.warranty,
      features: o.features,
      items: o.items.map((i) => ({ name: i.name, qty: i.qty, price: i.price })),
    })),
    a: (q.addOns ?? []).map((a) => ({ id: a.id, name: a.name, price: a.price })),
  }
}

describe('a signed PDF is stored once', () => {
  it('builds a missing file from the approval snapshot, then a resend keeps those exact bytes', async () => {
    const signed = quote(false)
    signed.options![0]!.name = 'Signed springs'
    const edited: QuoteData = {
      ...signed,
      title: 'Changed title',
      showItems: true,
      customer: { name: 'Renamed Person', address: '9 New Street', email: 'casey@example.com' },
      options: [{
        ...signed.options![0]!,
        name: 'Edited springs',
        warranty: 'Edited warranty',
        features: ['Edited feature'],
        items: [{ name: 'Edited line', qty: 1, price: 999 }],
      }],
      addOns: [{ id: 'extra', name: 'Edited extra', price: 50 }],
      approval: { ...approval, hash: 'signed-hash' },
    }
    const link = { snapshot: snapshotOf(signed, false), snapshot_hash: 'signed-hash' }
    let saved: Uint8Array | null = null
    let builds = 0
    const first = await resolveSignedPdf({
      read: async () => saved,
      build: async () => {
        builds += 1
        return renderAgreementPdf({ live: edited, link, business: 'UI Company', settings: { terms: 'Pay when the work is done.' } })
      },
      save: async (pdf) => { saved = pdf; return pdf },
    })
    const text = pdfText(first)
    expect(text).toContain('Signed springs')
    expect(text).toContain('LiftMaster spring')
    expect(text).toContain('Casey Buyer')
    expect(text).toContain('1 Oak Street')
    expect(text).toContain('Warranty: 5-year spring warranty')
    expect(text).toContain('Quiet drive')
    expect(text).toContain('Extra: Haul away')
    expect(text).toContain('$5.00')
    expect(text).not.toContain('Edited springs')
    expect(text).not.toContain('Edited line')
    expect(text).not.toContain('Edited warranty')
    expect(text).not.toContain('Edited feature')
    expect(text).not.toContain('Edited extra')
    expect(text).not.toContain('Renamed Person')
    expect(text).not.toContain('9 New Street')
    expect(text).not.toContain('Changed title')
    expect(text).not.toContain('$999.00')
    expect(text).not.toContain('$50.00')
    expect(text).not.toContain('$10.00')

    const resent = await resolveSignedPdf({
      read: async () => saved,
      build: async () => { builds += 1; throw new Error('rebuilt the signed PDF') },
      save: async () => { throw new Error('overwrote the signed PDF') },
    })
    expect(builds).toBe(1)
    expect(Buffer.from(resent).equals(Buffer.from(first))).toBe(true)
  })

  it('builds a legacy approval with no fingerprint from the link snapshot, not the live quote', async () => {
    const signed = quote(false)
    signed.options![0]!.name = 'Signed springs'
    const edited: QuoteData = {
      ...signed,
      showItems: true,
      options: [{ ...signed.options![0]!, name: 'Edited springs', items: [{ name: 'Edited line', qty: 1, price: 999 }] }],
      approval: { ...approval },
    }
    const text = pdfText(await renderAgreementPdf({
      live: edited,
      link: { snapshot: snapshotOf(signed, false) },
      business: 'UI Company',
      settings: {},
    }))
    expect(text).toContain('Signed springs')
    expect(text).not.toContain('Edited springs')
    expect(text).not.toContain('$999.00')
    expect(text).not.toContain('$10.00')
  })

  it('treats a snapshot with no breakdown flag as off, even if the live quote has it on', async () => {
    const signed = quote(true)
    const snap = snapshotOf(signed, true)
    delete (snap as { si?: boolean }).si
    const text = pdfText(await renderAgreementPdf({
      live: { ...signed, approval: { ...approval } },
      link: { snapshot: snap },
      business: 'UI Company',
      settings: {},
    }))
    expect(text).toContain('LiftMaster spring')
    expect(text).not.toContain('$10.00')
    expect(text).not.toContain('$21.00')
  })

  it('does not use a link snapshot from a different version than the one that was signed', async () => {
    const sent = quote(false)
    sent.options![0]!.name = 'Old sent version'
    const live: QuoteData = {
      ...quote(true),
      options: [{ ...quote(true).options![0]!, name: 'Signed on the iPad', items: [{ name: 'iPad line', qty: 1, price: 999 }] }],
      approval: { ...approval, hash: 'device-hash', showItems: true },
    }
    const text = pdfText(await renderAgreementPdf({
      live,
      link: { snapshot: snapshotOf(sent, false), snapshot_hash: 'sent-hash' },
      business: 'UI Company',
      settings: {},
    }))
    expect(text).toContain('Signed on the iPad')
    expect(text).toContain('$999.00')
    expect(text).not.toContain('Old sent version')
  })

  it('keeps the recorded breakdown flag when the snapshot says the other way', async () => {
    const signed = quote(true)
    const live: QuoteData = {
      ...signed,
      showItems: true,
      approval: { ...approval, hash: 'signed-hash', showItems: false },
    }
    const text = pdfText(await renderAgreementPdf({
      live,
      link: { snapshot: snapshotOf(signed, true), snapshot_hash: 'signed-hash' },
      business: 'UI Company',
      settings: {},
    }))
    expect(text).toContain('LiftMaster belt')
    expect(text).not.toContain('$10.00')
    expect(text).not.toContain('$21.00')
  })

  it('uses the quote row when no approval snapshot was stored', () => {
    const live = quote(true)
    expect(quoteFrozenForAgreement(live, null)).toBe(live)
    expect(quoteFrozenForAgreement(live, { snapshot: { note: 'not a quote' } })).toBe(live)
  })

  it('a missing object is built once and uploaded without replacing an existing file', async () => {
    const uploads: Array<{ upsert: boolean, bytes: Uint8Array }> = []
    const pdf = await keepSignedAgreement(memoryBucket({
      download: async () => ({ data: null, error: { message: 'Object not found', status: 400, statusCode: '404', error: 'not_found' } }),
      upload: async (_path, body, options) => {
        uploads.push({ upsert: options.upsert, bytes: body })
        return { error: null }
      },
    }), 'org/quote.pdf', () => renderAgreementPdf({
      live: quote(false),
      business: 'UI Company',
      settings: { terms: 'Pay when the work is done.' },
    }))
    expect(uploads).toHaveLength(1)
    expect(uploads[0]!.upsert).toBe(false)
    expect(Buffer.from(uploads[0]!.bytes).equals(Buffer.from(pdf))).toBe(true)
    const text = pdfText(pdf)
    expect(text).toContain('Total approved')
    expect(text).toContain('$36.00')
    expect(text).toContain('$5.00')
    expect(text).not.toContain('$10.00')
    expect(text).not.toContain('$21.00')
  })

  it('a standard 404 is missing, and a later duplicate upload keeps the first file', async () => {
    const first = new Uint8Array([7, 7, 7])
    let reads = 0
    const uploads: Array<{ upsert: boolean }> = []
    let built = 0
    const pdf = await keepSignedAgreement(memoryBucket({
      download: async () => {
        reads += 1
        if (reads === 1) return { data: null, error: { message: 'Object not found', status: 404, statusCode: '404', code: 'NoSuchKey' } }
        return { data: new Blob([first]), error: null }
      },
      upload: async (_path, _body, options) => {
        uploads.push({ upsert: options.upsert })
        return { error: { message: 'The resource already exists', status: 409, statusCode: '409', code: 'ResourceAlreadyExists' } }
      },
    }), 'org/quote.pdf', async () => {
      built += 1
      return new Uint8Array([1, 2, 3])
    })
    expect(built).toBe(1)
    expect(uploads).toEqual([{ upsert: false }])
    expect(Buffer.from(pdf).equals(Buffer.from(first))).toBe(true)
  })

  it('a storage error other than not-found does not rebuild or upload', async () => {
    const failures: StoredObjectError[] = [
      { message: 'Internal server error', status: 500, statusCode: '500' },
      { message: 'Access denied', status: 403, statusCode: '403', code: 'AccessDenied' },
      { message: 'fetch failed' },
      { message: 'Bucket not found', status: 404, statusCode: '404', code: 'NoSuchBucket' },
    ]
    for (const error of failures) {
      let built = 0
      let uploads = 0
      await expect(keepSignedAgreement(memoryBucket({
        download: async () => ({ data: null, error }),
        upload: async () => {
          uploads += 1
          return { error: null }
        },
      }), 'org/quote.pdf', async () => {
        built += 1
        return renderAgreementPdf({ live: quote(false), business: 'UI Company', settings: {} })
      })).rejects.toMatchObject({
        statusCode: 502,
        statusMessage: expect.stringContaining(error.message!),
      })
      expect(built).toBe(0)
      expect(uploads).toBe(0)
    }
  })

  it('an upload that is not a duplicate does not try again or replace the file', async () => {
    const uploads: Array<{ upsert: boolean }> = []
    await expect(keepSignedAgreement(memoryBucket({
      download: async () => ({ data: null, error: { message: 'Object not found', status: 404, code: 'NoSuchKey' } }),
      upload: async (_path, _body, options) => {
        uploads.push({ upsert: options.upsert })
        return { error: { message: 'upstream timeout', status: 503, statusCode: '503' } }
      },
    }), 'org/quote.pdf', async () => new Uint8Array([1]))).rejects.toMatchObject({
      statusCode: 502,
      statusMessage: expect.stringContaining('upstream timeout'),
    })
    expect(uploads).toEqual([{ upsert: false }])
  })

  it('keeps the file that won a race instead of the one just built', async () => {
    const kept = new Uint8Array([4, 5, 6])
    let built = false
    const out = await resolveSignedPdf({
      read: async () => null,
      build: async () => { built = true; return new Uint8Array([1]) },
      save: async () => kept,
    })
    expect(built).toBe(true)
    expect(out).toBe(kept)
  })
})
