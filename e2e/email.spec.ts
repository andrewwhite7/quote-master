// Emails, signed-copy PDFs and team notifications. Nothing is really sent:
// the test server writes each email to e2e/.outbox as a JSON file.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { inflateSync } from 'node:zlib'
import { PDFDocument } from 'pdf-lib'
import { test, expect, admin, newQuote, dbQuote, sendLink, customerPhone, signAndApprove, holds } from './fixtures'

interface Mail { to: string[], subject: string, text: string, html: string, attachments?: Array<{ filename: string, bytes: number, pdfHeader: string }> }
const OUTBOX = 'e2e/.outbox'
const mailTo = (addr: string): Mail[] => existsSync(OUTBOX)
  ? readdirSync(OUTBOX).map((f) => JSON.parse(readFileSync(`${OUTBOX}/${f}`, 'utf8')) as Mail).filter((m) => m.to.includes(addr.toLowerCase()) || m.to.includes(addr))
  : []
const rand = () => Math.random().toString(36).slice(2, 8)

/** Give this test's company a business email so its copies can be checked. */
async function setBusinessEmail(orgId: string) {
  const biz = `biz-${rand()}@example.com`
  const { data } = await admin.from('organizations').select('settings').eq('id', orgId).single()
  await admin.from('organizations').update({ settings: { ...(data!.settings ?? {}), email: biz } }).eq('id', orgId)
  return biz
}

async function pdfPages(orgId: string, quoteId: string) {
  const { data } = await admin.storage.from('agreements').download(`${orgId}/${quoteId}.pdf`)
  const buf = Buffer.from(await data!.arrayBuffer())
  if (process.env.PDF_DUMP) (await import('node:fs')).writeFileSync(process.env.PDF_DUMP, buf)
  return (await PDFDocument.load(buf)).getPageCount()
}
async function storedPdf(orgId: string, quoteId: string) {
  const { data } = await admin.storage.from('agreements').download(`${orgId}/${quoteId}.pdf`)
  return data ? Buffer.from(await data.arrayBuffer()).subarray(0, 5).toString() : null
}

test('Email sends the quote from the server with a button to the customer’s link', async ({ page, team }) => {
  const cust = `cust-${rand()}@example.com`
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Email Person')
  await page.getByPlaceholder('jane@email.com').fill(cust)
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Link ready')).toBeVisible({ timeout: 15_000 })
  await page.locator('.sheet').getByRole('button', { name: /Email/ }).click()
  // Tapping Email only opens the confirmation. Nothing is sent yet.
  const confirm = page.getByTestId('confirm-send')
  await expect(confirm).toBeVisible()
  await expect(confirm.getByText(cust)).toBeVisible()
  await page.waitForTimeout(1000)
  expect(mailTo(cust)).toHaveLength(0)
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  expect(mailTo(cust)).toHaveLength(0)
  await page.locator('.sheet').getByRole('button', { name: /Email/ }).click()
  await page.getByTestId('confirm-send-go').click()
  await expect(page.getByText(`Emailed to ${cust}`)).toBeVisible({ timeout: 15_000 })

  const [mail, ...more] = mailTo(cust)
  expect(more).toHaveLength(0)
  expect(mail!.subject).toMatch(/Your quote from/)
  expect(mail!.text).toMatch(/Hi Email Person,/)
  const url = mail!.text.match(/https?:\/\/\S+\/s\/[A-Za-z0-9_-]+/)?.[0]
  expect(url).toBeTruthy()
  expect(mail!.html).toContain(url!)
  expect(mail!.html).not.toMatch(/cost/i)
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.status).toBe('sent')
  const { data: ev } = await admin.from('quote_events').select('type').eq('quote_id', id).eq('type', 'emailed')
  expect(ev).toHaveLength(1)
})

test('Email confirmation: replace the recipient and add a second, one email each, bad address rejected', async ({ page }) => {
  const cust = `cust-${rand()}@example.com`, me = `me-${rand()}@example.com`, extra = `extra-${rand()}@example.com`
  await newQuote(page)
  await page.getByPlaceholder('jane@email.com').fill(cust)
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Link ready')).toBeVisible({ timeout: 15_000 })
  await page.locator('.sheet').getByRole('button', { name: /Email/ }).click()
  const confirm = page.getByTestId('confirm-send')
  await confirm.getByRole('button', { name: `Remove ${cust}` }).click()
  await confirm.getByLabel('Add another email').fill('not-an-email')
  await confirm.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(confirm.getByRole('alert')).toContainText('not a valid email')
  await confirm.getByLabel('Add another email').fill(`${me}, ${extra}`)
  await confirm.getByRole('button', { name: 'Add', exact: true }).click()
  await confirm.getByTestId('confirm-send-go').click()
  await expect(page.getByText(`Emailed to ${me}, ${extra}`)).toBeVisible({ timeout: 15_000 })
  expect(mailTo(cust)).toHaveLength(0)
  const [a] = mailTo(me), [b] = mailTo(extra)
  expect(mailTo(me)).toHaveLength(1)
  expect(mailTo(extra)).toHaveLength(1)
  expect(a!.text.match(/https?:\/\/\S+\/s\/[A-Za-z0-9_-]+/)?.[0]).toBe(b!.text.match(/https?:\/\/\S+\/s\/[A-Za-z0-9_-]+/)?.[0])
})

test('link approval: team told on first view and on approval; signed PDF stored and emailed to both', async ({ page, browser, team }, info) => {
  const biz = await setBusinessEmail(team.orgId)
  const cust = `cust-${rand()}@example.com`
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Pdf Signer')
  await page.getByPlaceholder('jane@email.com').fill(cust)
  const url = await sendLink(page)

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await expect(customer.getByText('Prepared for Pdf Signer')).toBeVisible()
  await expect.poll(() => mailTo(biz).filter((m) => m.subject.startsWith('Viewed:')).length).toBe(1)
  // The sender (the owner here) is copied on the same email.
  expect(mailTo(biz).find((m) => m.subject.startsWith('Viewed:'))!.to).toContain(team.owner.email.toLowerCase())

  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Pdf Signer')).toBeVisible()

  // Done before the approval response returns, so no waiting needed.
  expect(await storedPdf(team.orgId, id)).toBe('%PDF-')
  expect(await pdfPages(team.orgId, id)).toBe(1) // the signature record doesn't spill onto a blank page
  const custMail = mailTo(cust).find((m) => m.subject.startsWith('Your signed agreement'))
  expect(custMail?.attachments?.[0]).toMatchObject({ pdfHeader: '%PDF-', filename: expect.stringMatching(/signed\.pdf$/) })
  const bizMails = mailTo(biz)
  expect(bizMails.find((m) => m.subject.startsWith('Signed:'))?.attachments?.[0]?.pdfHeader).toBe('%PDF-')
  expect(bizMails.find((m) => m.subject.startsWith('Approved: Pdf Signer'))).toBeTruthy()
  expect(bizMails.filter((m) => m.subject.startsWith('Viewed:'))).toHaveLength(1) // reopening didn't re-notify

  // Only the team can download it (the editor button is tested below).
  const qs = `orgId=${team.orgId}&quoteId=${id}`
  expect((await customer.request.get(`/api/quotes/agreement?${qs}`)).status()).toBe(401)
  expect((await customer.request.post('/api/quotes/agreement', { data: { orgId: team.orgId, quoteId: id, resend: true } })).status()).toBe(401)
})

test('in-person approval: signed copy is made and emailed after it uploads, and opens from the editor', async ({ page, team }) => {
  const cust = `cust-${rand()}@example.com`
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Ipad Signer')
  await page.getByPlaceholder('jane@email.com').fill(cust)
  await page.getByRole('link', { name: 'Present' }).click()
  await signAndApprove(page)
  await expect(page.getByText('Approved by Ipad Signer')).toBeVisible()

  await expect.poll(() => storedPdf(team.orgId, id), { timeout: 20_000 }).toBe('%PDF-')
  await expect.poll(() => mailTo(cust).filter((m) => m.subject.startsWith('Your signed agreement')).length).toBe(1)
  // The team hears about in-person approvals too.
  await expect.poll(() => mailTo(team.owner.email).filter((m) => m.subject.startsWith('Approved: Ipad Signer')).length).toBe(1)

  await page.goto(`/q/${id}`)
  // Test browsers download PDFs instead of showing them, so check the request
  // the new tab makes, then fetch it ourselves.
  const req = page.context().waitForEvent('request', { predicate: (r) => /\/storage\/v1\/object\/sign\/agreements\//.test(r.url()), timeout: 15_000 })
  await page.getByRole('button', { name: /Signed copy \(PDF\)/ }).click()
  const pdf = await page.request.get((await req).url())
  expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-')
  // Opening the editor again doesn't email it a second time.
  await holds(async () => mailTo(cust).filter((m) => m.subject.startsWith('Your signed agreement')).length, 1, 500)
})

async function pdfBytes(orgId: string, quoteId: string) {
  const { data, error } = await admin.storage.from('agreements').download(`${orgId}/${quoteId}.pdf`)
  if (error || !data) throw error ?? new Error('no pdf')
  return Buffer.from(await data.arrayBuffer())
}

function decodeHex(hex: string): string {
  let out = ''
  for (let i = 0; i < hex.length; i += 2) out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2), 16))
  return out
}

/** Text drawn in the PDF. The streams are compressed, so a raw byte search misses it. */
function pdfText(buf: Buffer): string {
  const chunks: string[] = []
  const source = buf.toString('latin1')
  let from = 0
  while (from < source.length) {
    const at = source.indexOf('stream', from)
    if (at < 0) break
    let start = at + 'stream'.length
    if (source[start] === '\r') start++
    if (source[start] === '\n') start++
    const end = source.indexOf('endstream', start)
    if (end < 0) break
    const body = buf.subarray(start, end)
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

async function ownerToken(email: string) {
  const { data: authLink, error } = await admin.auth.admin.generateLink({ type: 'magiclink', email })
  if (error) throw error
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } })
  const verified = await client.auth.verifyOtp({ token_hash: authLink.properties.hashed_token, type: 'magiclink' })
  if (verified.error) throw verified.error
  const token = (await client.auth.getSession()).data.session?.access_token
  if (!token) throw new Error('no session')
  return token
}

test('resend keeps the stored signed PDF, and a missing file is rebuilt from the approval snapshot', async ({ page, browser, request, team }, info) => {
  test.setTimeout(60_000)
  const cust = `cust-${rand()}@example.com`
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Freeze Signer')
  await page.getByPlaceholder('jane@email.com').fill(cust)
  const url = await sendLink(page)

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Freeze Signer')).toBeVisible()
  await expect.poll(() => storedPdf(team.orgId, id), { timeout: 20_000 }).toBe('%PDF-')
  // Stop this device from uploading the unedited quote back over the change.
  await page.context().setOffline(true)
  await customer.context().close()
  const original = await pdfBytes(team.orgId, id)

  const row = await dbQuote(team.orgId, id)
  const optionId = row!.data.approval.optionId as string
  const { data: link } = await admin.from('quote_links').select('snapshot').eq('org_id', team.orgId).eq('quote_id', id).single()
  const signedOption = (link!.snapshot as { o: Array<{ id: string, name: string }> }).o.find((o) => o.id === optionId)
  expect(signedOption?.name).toBeTruthy()
  const token = await ownerToken(team.owner.email)
  const data = structuredClone(row!.data)
  for (const option of data.options ?? []) {
    option.name = 'EDITEDAFTERSIGNING'
    for (const item of option.items ?? []) item.name = 'EDITEDLINEAFTERSIGNING'
  }
  const { error: editError } = await admin.from('quotes').update({ data }).eq('org_id', team.orgId).eq('id', id)
  if (editError) throw editError
  expect((await dbQuote(team.orgId, id))!.data.options.find((o: { id: string }) => o.id === optionId).name).toBe('EDITEDAFTERSIGNING')

  const resent = await request.post('/api/quotes/agreement', {
    headers: { Authorization: `Bearer ${token}` },
    data: { orgId: team.orgId, quoteId: id, resend: true },
  })
  expect(resent.status()).toBe(200)
  expect((await pdfBytes(team.orgId, id)).equals(original)).toBe(true)

  const { error: removeError } = await admin.storage.from('agreements').remove([`${team.orgId}/${id}.pdf`])
  if (removeError) throw removeError
  const gone = await admin.storage.from('agreements').download(`${team.orgId}/${id}.pdf`)
  expect(gone.data).toBeFalsy()
  const rebuiltCall = await request.post('/api/quotes/agreement', {
    headers: { Authorization: `Bearer ${token}` },
    data: { orgId: team.orgId, quoteId: id, resend: true },
  })
  expect(rebuiltCall.status()).toBe(200)
  const rebuiltBytes = await pdfBytes(team.orgId, id)
  const rebuilt = pdfText(rebuiltBytes)
  expect(rebuilt).toContain(signedOption!.name)
  expect(rebuilt).not.toContain('EDITEDAFTERSIGNING')
  expect(rebuilt).not.toContain('EDITEDLINEAFTERSIGNING')

  const again = await request.post('/api/quotes/agreement', {
    headers: { Authorization: `Bearer ${token}` },
    data: { orgId: team.orgId, quoteId: id, resend: true },
  })
  expect(again.status()).toBe(200)
  expect((await pdfBytes(team.orgId, id)).equals(rebuiltBytes)).toBe(true)
})
