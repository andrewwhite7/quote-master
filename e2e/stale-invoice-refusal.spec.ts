// A 60d9806 tech device can keep a refused invoice with no stored server copy.
// After reload, that leftover warning must clear, and a real queued payment must stay.
import { test, expect, admin, createUser, signIn, confirmClosedDay } from './fixtures'
import { idbRows } from './localData'

const rand = () => Math.random().toString(36).slice(2, 8)
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function fp(s: string) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36) + s.length.toString(36)
}

async function makeInvoice(page: import('@playwright/test').Page, name: string, price: string) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Spring replacement')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill(price)
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  const jobId = page.url().split('/jobs/')[1]!
  await page.getByRole('button', { name: 'Complete & invoice now' }).click()
  await expect(page).toHaveURL(/\/invoices\//)
  const invoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
  return { jobId, invoiceId }
}

test('a leftover tech invoice refusal clears, and a queued payment stays', async ({ page, browser, team }, info) => {
  test.setTimeout(180_000)
  const stale = await makeInvoice(page, `Stale ${rand()}`, '80')
  const queued = await makeInvoice(page, `Queued ${rand()}`, '90')
  await expect.poll(async () => (await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('id', stale.invoiceId).maybeSingle()).data?.id).toBe(stale.invoiceId)
  await expect.poll(async () => (await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('id', queued.invoiceId).maybeSingle()).data?.id).toBe(queued.invoiceId)

  const tech = await createUser(team, 'tech', `tech-stale-w${info.workerIndex}`)
  await admin.from('members').update({ display_name: 'Tess Tech' }).eq('org_id', team.orgId).eq('user_id', tech.id)
  for (const jobId of [stale.jobId, queued.jobId]) {
    const row = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', jobId).maybeSingle()).data
    await admin.from('jobs').update({ data: { ...row!.data, assigneeId: tech.id, assigneeName: 'Tess Tech', assigneeIds: [tech.id], assigneeNames: ['Tess Tech'] } }).eq('org_id', team.orgId).eq('id', jobId)
  }

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const tp = await ctx.newPage()
  await signIn(tp, tech.email)
  await tp.goto(`/invoices/${stale.invoiceId}`)
  await expect(tp.getByTestId('invoice-total')).toBeVisible({ timeout: 20_000 })
  await expect.poll(async () => {
    const rows = await idbRows(tp)
    return Object.keys(rows).some((k) => k.endsWith('.sync'))
  }).toBe(true)

  const rows = await idbRows(tp)
  const invoiceKey = Object.keys(rows).find((k) => k.endsWith('.invoices'))!
  const syncKey = Object.keys(rows).find((k) => k.endsWith('.sync'))!
  const invoices = JSON.parse(rows[invoiceKey]!) as Array<Record<string, unknown>>
  const meta = JSON.parse(rows[syncKey]!) as {
    synced: { invoices: Record<string, string> }
    refusedRows?: Record<string, { fp: string, at: string }>
    base?: { invoices?: Record<string, string> }
  }
  const staleInv = invoices.find((inv) => inv.id === stale.invoiceId)!
  const queuedInv = invoices.find((inv) => inv.id === queued.invoiceId)!
  const staleBefore = fp(JSON.stringify(staleInv))
  staleInv.updatedAt = '2026-12-28T17:05:00.000Z'
  queuedInv.payments = [{ id: 'pay-queued', method: 'cash', amount: 15, at: '2026-12-28T18:00:00.000Z', by: tech.id }]
  queuedInv.status = 'partial'
  queuedInv.updatedAt = '2026-12-28T18:00:00.000Z'
  meta.synced.invoices[stale.invoiceId] = staleBefore
  meta.synced.invoices[queued.invoiceId] = meta.synced.invoices[queued.invoiceId] || staleBefore
  meta.refusedRows = { [`invoices:${stale.invoiceId}`]: { fp: fp(JSON.stringify(staleInv)), at: '2026-12-28T17:05:00.000Z' } }
  if (meta.base?.invoices) {
    delete meta.base.invoices[stale.invoiceId]
    delete meta.base.invoices[queued.invoiceId]
  }
  rows[invoiceKey] = JSON.stringify(invoices)
  rows[syncKey] = JSON.stringify(meta)
  await plantAndReload(tp, rows)

  await tp.goto('/settings')
  await expect(tp.getByText(/no permission/i)).toHaveCount(0, { timeout: 25_000 })
  await expect(tp.getByText(/needs attention/i)).toHaveCount(0)
  await expect(tp.getByTestId('refused-items')).toHaveCount(0)

  await tp.goto(`/invoices/${queued.invoiceId}`)
  await expect(tp.getByTestId('balance')).toContainText('still due')
  await expect.poll(async () => {
    const data = (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', queued.invoiceId).maybeSingle()).data?.data
    return data?.payments?.some((p: { id?: string }) => p.id === 'pay-queued') ?? false
  }, { timeout: 25_000 }).toBe(true)

  // A refused payment keeps the chip up, so the phone layout can be checked.
  const held = await idbRows(tp)
  const heldInvoices = JSON.parse(held[invoiceKey]!) as Array<Record<string, unknown>>
  const heldMeta = JSON.parse(held[syncKey]!) as {
    synced: { invoices: Record<string, string> }
    refusedRows?: Record<string, { fp: string, at: string }>
    base?: { invoices?: Record<string, string> }
  }
  const heldInv = heldInvoices.find((inv) => inv.id === stale.invoiceId)!
  const heldBefore = fp(JSON.stringify(heldInv))
  heldInv.payments = [{ id: 'pay-held', method: 'cash', amount: 10, at: '2026-12-28T19:00:00.000Z', by: tech.id }]
  heldInv.status = 'partial'
  heldInv.updatedAt = '2026-12-28T19:00:00.000Z'
  heldMeta.synced.invoices[stale.invoiceId] = heldBefore
  heldMeta.refusedRows = { [`invoices:${stale.invoiceId}`]: { fp: fp(JSON.stringify(heldInv)), at: '2026-12-28T19:00:00.000Z' } }
  if (heldMeta.base?.invoices) delete heldMeta.base.invoices[stale.invoiceId]
  held[invoiceKey] = JSON.stringify(heldInvoices)
  held[syncKey] = JSON.stringify(heldMeta)
  await tp.setViewportSize({ width: 390, height: 844 })
  await plantAndReload(tp, held)
  await tp.goto(`/invoices/${stale.invoiceId}`)
  await expect(tp.getByText('1 change needs attention')).toBeVisible({ timeout: 20_000 })
  await expectInvoiceClearOfBanner(tp)
  await tp.emulateMedia({ colorScheme: 'dark' })
  await expectInvoiceClearOfBanner(tp)
  await expect.poll(async () => {
    const data = (await admin.from('invoices').select('data').eq('org_id', team.orgId).eq('id', stale.invoiceId).maybeSingle()).data?.data
    return data?.payments?.some((p: { id?: string }) => p.id === 'pay-held') ?? false
  }).toBe(false)
  await ctx.close()
})

/**
 * Write the planted rows and reload in one turn. The open page saves its
 * in-memory copy on hide, and a save between the write and the reload puts
 * the older invoice back, which drops the planted payment and refusal.
 */
async function plantAndReload(page: import('@playwright/test').Page, rows: Record<string, string>) {
  const navigated = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
  await page.evaluate(async (saved) => {
    const block = (event: Event) => { event.stopImmediatePropagation() }
    window.addEventListener('pagehide', block, true)
    window.addEventListener('freeze', block, true)
    document.addEventListener('visibilitychange', block, true)
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open('qm-data', 1)
      req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv') }
      req.onerror = () => reject(req.error)
      req.onsuccess = () => {
        const db = req.result
        const tx = db.transaction('kv', 'readwrite')
        const store = tx.objectStore('kv')
        store.clear()
        for (const [key, value] of Object.entries(saved)) store.put(value, key)
        tx.oncomplete = () => { db.close(); resolve() }
        tx.onerror = () => { db.close(); reject(tx.error) }
      }
    })
    location.reload()
  }, rows).catch((err) => {
    if (!/context was destroyed|navigation/i.test(String(err))) throw err
  })
  await navigated
}

async function expectInvoiceClearOfBanner(page: import('@playwright/test').Page) {
  const chip = page.locator('.sync-chip')
  await expect(chip).toBeVisible()
  const invoice = page.locator('.invoice-page')
  await invoice.evaluate((el) => { el.scrollTop = 0 })
  const chipBox = (await chip.boundingBox())!
  const pageBox = (await invoice.boundingBox())!
  expect(pageBox.y + pageBox.height, 'invoice scrollport ends above the sync banner').toBeLessThanOrEqual(chipBox.y + 1)
  for (const target of [page.getByTestId('payments-heading'), page.locator('.payments-list .list-row').first(), page.locator('.total-row')]) {
    await target.scrollIntoViewIfNeeded()
    const box = (await target.boundingBox())!
    const pageBox = (await invoice.boundingBox())!
    const visibleBottom = Math.min(box.y + box.height, pageBox.y + pageBox.height)
    expect(visibleBottom, 'invoice content stays above the sync banner').toBeLessThanOrEqual(chipBox.y + 1)
  }
}

test('a tech payment refusal clears after the owner deletes that invoice', async ({ page, browser, team }, info) => {
  test.setTimeout(180_000)
  const gone = await makeInvoice(page, `Gone ${rand()}`, '70')
  await expect.poll(async () => (await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('id', gone.invoiceId).maybeSingle()).data?.id).toBe(gone.invoiceId)

  const tech = await createUser(team, 'tech', `tech-gone-w${info.workerIndex}`)
  await admin.from('members').update({ display_name: 'Tess Tech' }).eq('org_id', team.orgId).eq('user_id', tech.id)
  const row = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('id', gone.jobId).maybeSingle()).data
  await admin.from('jobs').update({ data: { ...row!.data, assigneeId: tech.id, assigneeName: 'Tess Tech', assigneeIds: [tech.id], assigneeNames: ['Tess Tech'] } }).eq('org_id', team.orgId).eq('id', gone.jobId)

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const tp = await ctx.newPage()
  await signIn(tp, tech.email)
  await tp.goto(`/invoices/${gone.invoiceId}`)
  await expect(tp.getByTestId('invoice-total')).toBeVisible({ timeout: 20_000 })
  await expect.poll(async () => Object.keys(await idbRows(tp)).some((k) => k.endsWith('.sync'))).toBe(true)

  const rows = await idbRows(tp)
  const invoiceKey = Object.keys(rows).find((k) => k.endsWith('.invoices'))!
  const syncKey = Object.keys(rows).find((k) => k.endsWith('.sync'))!
  const invoices = JSON.parse(rows[invoiceKey]!) as Array<Record<string, unknown>>
  const meta = JSON.parse(rows[syncKey]!) as {
    synced: { invoices: Record<string, string> }
    refusedRows?: Record<string, { fp: string, at: string }>
    lastPull?: { invoices?: string }
  }
  const inv = invoices.find((item) => item.id === gone.invoiceId)!
  const before = fp(JSON.stringify(inv))
  inv.payments = [{ id: 'pay-gone', method: 'cash', amount: 10, at: '2026-12-28T19:00:00.000Z', by: tech.id }]
  inv.status = 'partial'
  inv.updatedAt = '2026-12-28T19:00:00.000Z'
  meta.synced.invoices[gone.invoiceId] = before
  meta.refusedRows = { [`invoices:${gone.invoiceId}`]: { fp: fp(JSON.stringify(inv)), at: '2026-12-28T19:00:00.000Z' } }
  // Cursor past the deletion, so the next pull is incremental and does not
  // itself return the deleted row.
  meta.lastPull = { ...(meta.lastPull ?? {}), invoices: new Date().toISOString() }
  rows[invoiceKey] = JSON.stringify(invoices)
  rows[syncKey] = JSON.stringify(meta)

  const deleted = await admin.from('invoices').update({ deleted: true }).eq('org_id', team.orgId).eq('id', gone.invoiceId)
  expect(deleted.error).toBeNull()

  await plantAndReload(tp, rows)
  await tp.goto('/settings')
  await expect(tp.getByText(/no permission/i)).toHaveCount(0, { timeout: 25_000 })
  await expect(tp.getByText(/needs attention/i)).toHaveCount(0)
  await expect(tp.getByTestId('refused-items')).toHaveCount(0)
  await expect.poll(async () => {
    const saved = await idbRows(tp)
    const key = Object.keys(saved).find((k) => k.endsWith('.invoices'))
    const list = key ? JSON.parse(saved[key]!) as Array<{ id: string }> : []
    return list.some((inv) => inv.id === gone.invoiceId)
  }, { timeout: 25_000 }).toBe(false)
  await ctx.close()
})
