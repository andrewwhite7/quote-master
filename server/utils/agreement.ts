// The signed agreement: a PDF of what the customer chose and signed, plus the
// e-signature record (consent, time, IP, device, fingerprint of the version).
// Stored privately (bucket "agreements") and emailed to the customer and you.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import { showsAddonPrice } from '../../app/utils/estimatePresent'
import { visibleFeatures } from '../../app/utils/features'

interface Item { name: string, qty: number, price: number }
interface Option { id: string, tier?: string, name: string, warranty?: string, features?: string[], items: Item[] }
interface AddOn { id: string, name: string, price: number }
interface Approval {
  optionId: string, addOnIds?: string[], total: number, signedName: string, signature?: string, at: string,
  via?: 'device' | 'link' | 'owner', markedBy?: string, consent?: string, hash?: string, ip?: string, userAgent?: string
  /** Breakdown flag at the moment of approval. Missing on older approvals. */
  showItems?: boolean
}
export interface QuoteData {
  number?: number, title?: string, note?: string, createdAt?: string
  customer?: { name?: string, phone?: string, email?: string, address?: string }
  options?: Option[], addOns?: AddOn[], approval?: Approval
  /** #25: line prices were on the estimate only when this was on. `si` is the shared-link name. */
  showItems?: boolean
  si?: boolean
}

const NAVY = rgb(0.106, 0.227, 0.361)
const INK = rgb(0.06, 0.09, 0.16)
const GREY = rgb(0.45, 0.5, 0.58)
const LINE = rgb(0.88, 0.9, 0.93)

/** The PDF's built-in fonts only cover Western characters; swap the rest. */
const safe = (s: unknown) => String(s ?? '')
  .replace(/[✓✔]/g, '-').replace(/[★☆]/g, '*').replace(/[\u2028\u2029]/g, ' ')
  .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF\u2013\u2014\u2018\u2019\u201C\u201D\u2022\u2026\u20AC\u2122]/g, '')

const money = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 }).format(n)
const when = (iso: string) => new Date(iso).toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'long', timeStyle: 'short' }) + ' (Central)'

/** Marked approved by the office: nobody signed, so there's no signed agreement to make. */
export function assertSigned(a: Approval | undefined): asserts a is Approval {
  if (!a) throw createError({ statusCode: 409, statusMessage: 'This quote hasn’t been approved yet' })
  if (a.via === 'owner') throw createError({ statusCode: 409, statusMessage: 'This quote was marked approved without a signature, so there’s no signed agreement' })
}
export async function buildAgreementPdf(o: {
  business: string, settings: OrgSettings, quote: QuoteData, linkViews?: string[], sentAt?: string
}) {
  const a = o.quote.approval
  assertSigned(a)
  const opt = (o.quote.options ?? []).find((x) => x.id === a.optionId)
  const extras = (o.quote.addOns ?? []).filter((x) => (a.addOnIds ?? []).includes(x.id))

  const pdf = await PDFDocument.create()
  pdf.setTitle(`Signed agreement - Quote #${o.quote.number ?? ''}`)
  pdf.setAuthor(o.business)
  pdf.setCreationDate(new Date(a.at))
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)

  const W = 612, H = 792, M = 54
  let page: PDFPage = pdf.addPage([W, H])
  let y = H - M

  const need = (h: number) => { if (y - h < M) { page = pdf.addPage([W, H]); y = H - M } }
  const wrap = (text: string, f: PDFFont, size: number, width: number) => {
    const out: string[] = []
    for (const para of safe(text).split('\n')) {
      let line = ''
      for (const word of para.split(/\s+/)) {
        const next = line ? `${line} ${word}` : word
        if (f.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = word } else line = next
      }
      out.push(line)
    }
    return out
  }
  const text = (s: string, opts: { size?: number, f?: PDFFont, color?: ReturnType<typeof rgb>, x?: number, width?: number, gap?: number } = {}) => {
    const size = opts.size ?? 10, f = opts.f ?? font, x = opts.x ?? M, width = opts.width ?? W - M - x
    for (const l of wrap(s, f, size, width)) {
      need(size + 4)
      page.drawText(l, { x, y: y - size, size, font: f, color: opts.color ?? INK })
      y -= size + (opts.gap ?? 3.5)
    }
  }
  const right = (s: string, size: number, f: PDFFont, yy: number) => page.drawText(safe(s), { x: W - M - f.widthOfTextAtSize(safe(s), size), y: yy, size, font: f, color: INK })
  const rule = () => { need(12); page.drawLine({ start: { x: M, y: y - 4 }, end: { x: W - M, y: y - 4 }, thickness: 0.75, color: LINE }); y -= 14 }
  const heading = (s: string) => { y -= 4; text(s.toUpperCase(), { size: 9, f: bold, color: GREY, gap: 6 }) }

  // ---- Header band
  page.drawRectangle({ x: 0, y: H - 76, width: W, height: 76, color: NAVY })
  page.drawText(safe(o.business), { x: M, y: H - 40, size: 18, font: bold, color: rgb(1, 1, 1) })
  const sub = [o.settings.website, o.settings.phone, o.settings.license ? `Lic. ${o.settings.license}` : ''].filter(Boolean).join('  |  ')
  page.drawText(safe(sub), { x: M, y: H - 59, size: 10, font, color: rgb(0.85, 0.9, 0.97) })
  y = H - 76 - 22

  text(`Signed agreement - Quote #${o.quote.number ?? ''}`, { size: 17, f: bold, gap: 6 })
  text(`${o.quote.title ?? ''}  ·  Approved ${when(a.at)}`, { color: GREY })
  rule()

  heading('Customer')
  const c = o.quote.customer ?? {}
  text(c.name || a.signedName, { f: bold })
  for (const l of [c.address, c.phone, c.email]) if (l) text(l, { color: GREY })

  heading('Work approved')
  // Prefer the flag recorded at approval. Older approvals have none, so they
  // follow the quote's current flag.
  const recorded = o.quote.approval?.showItems
  const showLinePrices = typeof recorded === 'boolean'
    ? recorded
    : (o.quote.showItems === true || o.quote.si === true)
  if (opt) {
    text(`${opt.tier ? opt.tier + ' - ' : ''}${opt.name}`, { size: 13, f: bold, gap: 6 })
    if (opt.warranty) text(`Warranty: ${opt.warranty}`)
    for (const f of visibleFeatures(opt)) text(`•  ${f}`, { x: M + 6 })
    y -= 4
    for (const it of opt.items) {
      need(16)
      const label = `${it.name}${it.qty !== 1 ? `  x ${it.qty}` : ''}`
      page.drawText(safe(label).slice(0, 90), { x: M, y: y - 10.5, size: 10.5, font, color: INK })
      if (showLinePrices && Number.isFinite(it.qty) && Number.isFinite(it.price)) right(money(it.qty * it.price), 10.5, font, y - 10.5)
      y -= 16
    }
  } else {
    text('(The option chosen was later removed from the quote. Total below is what was approved.)', { color: GREY })
  }
  for (const x of extras) {
    need(16)
    page.drawText(safe(`Extra: ${x.name}`).slice(0, 90), { x: M, y: y - 10.5, size: 10.5, font, color: INK })
    if (showsAddonPrice(x.price)) right(money(x.price), 10.5, font, y - 10.5)
    y -= 16
  }
  rule()
  need(20)
  page.drawText('Total approved', { x: M, y: y - 13, size: 13, font: bold, color: INK })
  right(money(a.total), 13, bold, y - 13)
  y -= 24

  if (o.settings.terms) { heading('Terms'); text(o.settings.terms, { color: GREY }) }

  heading('Authorization')
  text(`By signing, the customer authorized ${o.business} to complete the work above for ${money(a.total)}.`)
  if (a.consent) text(`Agreed: "${a.consent}"`)

  // ---- Signature
  heading('Signature')
  if (a.signature?.startsWith('data:image/png;base64,')) {
    try {
      const img = await pdf.embedPng(Buffer.from(a.signature.split(',')[1]!, 'base64'))
      const scale = Math.min(200 / img.width, 54 / img.height, 1)
      need(img.height * scale + 10)
      page.drawImage(img, { x: M, y: y - img.height * scale, width: img.width * scale, height: img.height * scale })
      y -= img.height * scale + 6
    } catch { text('(signature image could not be read)', { color: GREY }) }
  }
  page.drawLine({ start: { x: M, y: y - 2 }, end: { x: M + 240, y: y - 2 }, thickness: 0.75, color: INK })
  y -= 8
  text(`${a.signedName}  ·  ${when(a.at)}`, { f: bold })

  // ---- Audit record (built first so it can be kept together on one page)
  const rows: Array<[string, string]> = [
    ['Signed', a.via === 'link' ? 'On the customer\'s own device, from their quote link' : 'In person, on the technician\'s device'],
    ['Time (UTC)', new Date(a.at).toISOString()],
    ...(a.ip ? [['IP address', a.ip] as [string, string]] : []),
    ...(a.userAgent ? [[a.via === 'link' ? 'Device' : 'Signed on', a.via === 'link' ? a.userAgent : `Technician's device: ${a.userAgent}`] as [string, string]] : []),
    ...(o.sentAt ? [['Quote sent', when(o.sentAt)] as [string, string]] : []),
    ...((o.linkViews ?? []).length ? [['Viewed', (o.linkViews ?? []).slice(0, 6).map(when).join('; ')] as [string, string]] : []),
    ...(a.hash ? [['Fingerprint', `SHA-256 ${a.hash}`] as [string, string]] : []),
  ]
  const note = 'The fingerprint identifies the exact version of the quote that was shown and signed.'
  const blockH = 30 + rows.reduce((h, [, v]) => h + wrap(v, font, 8.5, W - M - (M + 80)).length * 12, 0) + 6 + wrap(note, font, 8, W - 2 * M).length * 12
  need(blockH)
  heading('Signature record')
  for (const [k, v] of rows) {
    const lines = wrap(v, font, 8.5, W - M - (M + 80))
    need(lines.length * 12)
    page.drawText(k, { x: M, y: y - 8.5, size: 8.5, font: bold, color: GREY })
    for (const l of lines) { page.drawText(l, { x: M + 80, y: y - 8.5, size: 8.5, font, color: GREY }); y -= 12 }
  }
  y -= 6
  text(note, { size: 8, color: GREY })

  return await pdf.save()
}

/** Shared-link row. The snapshot is the version frozen when the quote was sent. */
export interface AgreementLink {
  snapshot?: unknown
  snapshot_hash?: string | null
}

function isAgreementSnapshot(value: unknown): value is {
  n?: unknown, d?: unknown, t?: unknown, note?: unknown, si?: unknown, c?: unknown, o: unknown, a?: unknown
} {
  return !!value && typeof value === 'object' && Array.isArray((value as { o?: unknown }).o)
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function snapshotOptions(value: unknown): Option[] {
  if (!Array.isArray(value)) return []
  const out: Option[] = []
  for (const row of value) {
    if (!row || typeof row !== 'object') continue
    const o = row as Record<string, unknown>
    if (typeof o.id !== 'string') continue
    const items: Item[] = []
    for (const item of Array.isArray(o.items) ? o.items : []) {
      if (!item || typeof item !== 'object') continue
      const i = item as Record<string, unknown>
      const price = finiteNumber(i.price)
      items.push({
        name: typeof i.name === 'string' ? i.name : '',
        // A missing quantity is not shown as zero. 1 leaves the "x N" label off.
        qty: finiteNumber(i.qty) ?? 1,
        // A missing price stays non-numeric so the PDF does not show it as $0.
        price: price ?? Number.NaN,
      })
    }
    out.push({
      id: o.id,
      tier: typeof o.tier === 'string' ? o.tier : undefined,
      name: typeof o.name === 'string' ? o.name : '',
      warranty: typeof o.warranty === 'string' ? o.warranty : undefined,
      features: Array.isArray(o.features) ? o.features.filter((f): f is string => typeof f === 'string') : undefined,
      items,
    })
  }
  return out
}

function snapshotAddOns(value: unknown): AddOn[] {
  if (!Array.isArray(value)) return []
  const out: AddOn[] = []
  for (const row of value) {
    if (!row || typeof row !== 'object') continue
    const a = row as Record<string, unknown>
    if (typeof a.id !== 'string') continue
    const price = finiteNumber(a.price)
    out.push({
      id: a.id,
      name: typeof a.name === 'string' ? a.name : '',
      price: price ?? Number.NaN,
    })
  }
  return out
}

function snapshotCustomer(snap: { c?: unknown }, live: QuoteData): QuoteData['customer'] {
  const c = snap.c && typeof snap.c === 'object' ? snap.c as { name?: unknown, address?: unknown } : {}
  return {
    name: typeof c.name === 'string' ? c.name : live.customer?.name,
    address: typeof c.address === 'string' ? c.address : live.customer?.address,
    // The link snapshot never stored phone or email. They are contact details,
    // not the priced work, and the PDF has always shown them from the quote.
    phone: live.customer?.phone,
    email: live.customer?.email,
  }
}

/**
 * The quote a missing PDF is built from.
 * A link snapshot is the approval snapshot when its hash is the one the
 * customer signed, and also when an older approval stored no fingerprint.
 * Option names, warranty, features, lines, extras, title, and the breakdown
 * flag come from that snapshot. The signature record stays the approval
 * already saved on the quote. #227's recorded showItems on that approval
 * still wins inside the PDF.
 * A snapshot for a different version is not used. With no snapshot at all
 * (an in-person approval that was never sent), the quote row is the only copy.
 */
export function quoteFrozenForAgreement(live: QuoteData, link?: AgreementLink | null): QuoteData {
  const snap = link?.snapshot
  if (!isAgreementSnapshot(snap)) return live
  const hash = live.approval?.hash
  const recorded = typeof hash === 'string' && hash.length > 0
  if (recorded && hash !== link?.snapshot_hash) return live
  return {
    number: finiteNumber(snap.n) ?? live.number,
    title: typeof snap.t === 'string' ? snap.t : live.title,
    note: typeof snap.note === 'string' ? snap.note : live.note,
    createdAt: typeof snap.d === 'string' ? snap.d : live.createdAt,
    customer: snapshotCustomer(snap, live),
    options: snapshotOptions(snap.o),
    addOns: snapshotAddOns(snap.a),
    approval: live.approval,
    showItems: snap.si === true,
    si: snap.si === true,
  }
}

/** Build the PDF for a quote that does not yet have a stored file. */
export async function renderAgreementPdf(input: {
  live: QuoteData
  link?: AgreementLink | null
  business: string
  settings: OrgSettings
  linkViews?: string[]
  sentAt?: string
}) {
  return buildAgreementPdf({
    business: input.business,
    settings: input.settings,
    quote: quoteFrozenForAgreement(input.live, input.link),
    linkViews: input.linkViews,
    sentAt: input.sentAt,
  })
}

/**
 * The bytes to keep. A file already in storage is the signed copy: the
 * builder is not called and nothing is uploaded over it.
 */
export async function resolveSignedPdf(deps: {
  read: () => Promise<Uint8Array | null>
  build: () => Promise<Uint8Array>
  save: (pdf: Uint8Array) => Promise<Uint8Array>
}): Promise<Uint8Array> {
  const stored = await deps.read()
  if (stored) return stored
  const built = await deps.build()
  return deps.save(built)
}

/** What storage returns when a download or upload does not succeed. */
export interface StoredObjectError {
  message?: string
  status?: number | string
  statusCode?: number | string
  /** Service code such as NoSuchKey, or the `error` field on older replies. */
  code?: string
  error?: string
}

export interface AgreementStorage {
  download: (path: string) => PromiseLike<{
    data: { arrayBuffer: () => Promise<ArrayBuffer> } | null
    error: StoredObjectError | null
  }>
  upload: (
    path: string,
    body: Uint8Array,
    options: { contentType: 'application/pdf', upsert: false },
  ) => PromiseLike<{ error: StoredObjectError | null }>
}

/**
 * True only when this object is absent. A 5xx, a refusal, or a network
 * failure is not absence: treating those as "no file" would build a new PDF.
 */
export function isStoredAgreementMissing(error: StoredObjectError | null | undefined): boolean {
  if (!error) return false
  const status = Number(error.status)
  const statusCode = String(error.statusCode ?? '').trim()
  const code = String(error.code ?? error.error ?? '').trim().toLowerCase()
  const message = String(error.message ?? '').trim().toLowerCase()
  if (Number.isFinite(status) && (status >= 500 || status === 401 || status === 403 || status === 408 || status === 429)) return false
  if (code === 'nosuchbucket' || code === 'accessdenied' || code === 'internalerror') return false
  if (message === 'bucket not found' || message.startsWith('bucket not found')) return false
  const reported404 = status === 404 || statusCode === '404'
  const objectMissing = code === 'nosuchkey' || code === 'not_found' || code === 'notfound'
    || message === 'object not found' || message.startsWith('object not found')
  // Storage has answered a missing object with HTTP 400 and statusCode 404.
  if (objectMissing && (reported404 || status === 400)) return true
  return reported404 && !code
}

function agreementReadError(error: StoredObjectError | null | undefined, fallback: string): never {
  const detail = error?.message?.trim() || fallback
  throw createError({ statusCode: 502, statusMessage: `Couldn’t read the signed agreement: ${detail}` })
}

/** The stored file, or null when it is genuinely absent. Any other storage error is thrown. */
export async function readStoredAgreementFrom(bucket: AgreementStorage, path: string): Promise<Uint8Array | null> {
  const down = await bucket.download(path)
  if (down.error) {
    if (isStoredAgreementMissing(down.error)) return null
    agreementReadError(down.error, 'The signed agreement could not be read')
  }
  if (!down.data) agreementReadError(null, 'The signed agreement could not be read')
  return new Uint8Array(await down.data.arrayBuffer())
}

function isAlreadyStored(error: StoredObjectError): boolean {
  const status = Number(error.status)
  const statusCode = String(error.statusCode ?? '').trim()
  const code = String(error.code ?? error.error ?? '').trim().toLowerCase()
  const message = String(error.message ?? '').trim().toLowerCase()
  if (code === 'resourcealreadyexists' || code === 'duplicate' || code === 'already_exists') return true
  if (message.includes('already exists') || message === 'duplicate') return true
  return status === 409 || statusCode === '409'
}

/**
 * Write the PDF only if the object is not already there. upsert is false, so
 * an existing object is never replaced. A race keeps the bytes that landed first.
 */
export async function storeAgreementOnceWith(bucket: AgreementStorage, path: string, pdf: Uint8Array): Promise<Uint8Array> {
  const up = await bucket.upload(path, pdf, { contentType: 'application/pdf', upsert: false })
  if (!up.error) return pdf
  if (!isAlreadyStored(up.error)) {
    const detail = up.error.message?.trim() || 'The signed agreement could not be saved'
    throw createError({ statusCode: 502, statusMessage: `Couldn’t save the agreement: ${detail}` })
  }
  const existing = await readStoredAgreementFrom(bucket, path)
  if (existing) return existing
  const detail = up.error.message?.trim() || 'The signed agreement is already stored'
  throw createError({ statusCode: 502, statusMessage: `Couldn’t save the agreement: ${detail}` })
}

/**
 * Return the stored signed PDF. Build and upload only when the object is
 * missing. A storage error does not build and does not upload.
 */
export async function keepSignedAgreement(bucket: AgreementStorage, path: string, build: () => Promise<Uint8Array>): Promise<Uint8Array> {
  const stored = await readStoredAgreementFrom(bucket, path)
  if (stored) return stored
  return storeAgreementOnceWith(bucket, path, await build())
}

/**
 * The stored signed PDF, creating it on the first request. Later calls
 * return the same bytes. The quote row is the live quote, for the email
 * address; the PDF is not rebuilt from it.
 */
export async function ensureAgreementPdf(orgId: string, quoteId: string) {
  const db = adminClient()
  const { data: q } = await db.from('quotes').select('number, data').eq('org_id', orgId).eq('id', quoteId).maybeSingle()
  if (!q) throw createError({ statusCode: 404, statusMessage: 'Quote not found' })
  const live = { ...(q.data as QuoteData), number: q.number as number }
  assertSigned(live.approval)
  const path = `${orgId}/${quoteId}.pdf`
  const pdf = await keepSignedAgreement(db.storage.from('agreements'), path, async () => {
    const [{ data: link }, org, { data: evs }] = await Promise.all([
      db.from('quote_links').select('snapshot, snapshot_hash').eq('org_id', orgId).eq('quote_id', quoteId).maybeSingle(),
      getOrg(orgId),
      db.from('quote_events').select('type, at').eq('org_id', orgId).eq('quote_id', quoteId).order('at'),
    ])
    const sentAt = evs?.find((e) => e.type === 'sent' || e.type === 'emailed')?.at as string | undefined
    const views = (evs ?? []).filter((e) => e.type === 'viewed').map((e) => e.at as string)
    return renderAgreementPdf({ live, link, business: org.business, settings: org.settings, linkViews: views, sentAt })
  })
  return { path, pdf, quote: live }
}

/**
 * Email the signed PDF to the customer and the business. The file is written
 * once, at the first request after approval, and never replaced. A resend
 * attaches that same file.
 */
export async function deliverAgreement(orgId: string, quoteId: string, opts: { resend?: boolean } = {}) {
  const db = adminClient()
  const { path, pdf, quote } = await ensureAgreementPdf(orgId, quoteId)
  assertSigned(quote.approval)
  const org = await getOrg(orgId)

  const { data: evs } = await db.from('quote_events').select('type, detail').eq('org_id', orgId).eq('quote_id', quoteId).order('at')

  const already = (evs ?? []).some((e) => {
    if (e.type !== 'agreement') return false
    const d = (e.detail ?? {}) as { emailed?: string[], skipped?: string[], redirected?: string[] }
    return Boolean(d.emailed?.length || d.skipped?.length || d.redirected?.length)
  })
  const emailed: string[] = []
  const skipped: string[] = []
  const redirected: string[] = []
  if (!already || opts.resend) {
    const filename = `${safe(org.business).replace(/[^A-Za-z0-9]+/g, '-')}-Quote-${quote.number}-signed.pdf`
    const custEmail = quote.customer?.email
    const first = (quote.customer?.name || quote.approval.signedName).trim().split(/\s+/)[0]
    if (isEmail(custEmail)) {
      const customerCopy = await sendEmail({
        orgId, qaSandbox: org.qaSandbox, to: custEmail, fromName: org.business, replyTo: isEmail(org.settings.email) ? org.settings.email : undefined,
        subject: `Your signed agreement - Quote #${quote.number}`,
        text: `Hi ${first}, thanks for choosing ${org.business}. Your signed agreement for quote #${quote.number} (${usd(quote.approval.total)}) is attached. Questions? Call ${org.settings.phone ?? ''}.`,
        html: emailLayout({ business: org.business, phone: org.settings.phone, website: org.settings.website, body:
          `<p style="margin:0 0 12px">Hi ${esc(first)},</p><p style="margin:0 0 12px">Thanks for choosing ${esc(org.business)}. Your signed agreement for quote #${esc(quote.number)} is attached for your records.</p>
           <p style="margin:0 0 12px;font-size:20px;font-weight:800;color:#1b3a5c">${esc(usd(quote.approval.total))}</p>
           <p style="margin:0;color:#475467">Questions? Call ${esc(org.settings.phone ?? '')}.</p>` }),
        attachments: [{ filename, content: pdf }],
      })
      noteQaDelivery(customerCopy.delivery, custEmail, { emailed, skipped, redirected })
    }
    if (isEmail(org.settings.email) && org.settings.email.toLowerCase() !== custEmail?.toLowerCase()) {
      const businessCopy = await sendEmail({
        orgId, qaSandbox: org.qaSandbox, to: org.settings.email, fromName: org.business,
        subject: `Signed: quote #${quote.number} - ${quote.customer?.name || quote.approval.signedName} - ${usd(quote.approval.total)}`,
        text: `Signed agreement for quote #${quote.number} attached.`,
        html: emailLayout({ business: org.business, body: `<p style="margin:0">Signed agreement for quote #${esc(quote.number)} (${esc(quote.customer?.name || quote.approval.signedName)}, ${esc(usd(quote.approval.total))}) is attached.</p>` }),
        attachments: [{ filename, content: pdf }],
      })
      noteQaDelivery(businessCopy.delivery, org.settings.email, { emailed, skipped, redirected })
    }
  }
  await db.from('quote_events').insert({
    org_id: orgId, quote_id: quoteId, type: 'agreement',
    detail: { path, emailed, ...(skipped.length ? { skipped } : {}), ...(redirected.length ? { redirected } : {}), bytes: pdf.length },
  })
  return { path, emailed, alreadySent: already && !opts.resend }
}
