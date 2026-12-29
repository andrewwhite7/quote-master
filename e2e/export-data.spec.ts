// Owner downloads one ZIP from Settings. A tech has no button and the server
// answers 403. Rows belong to a throwaway company on the dev project, plus a
// second throwaway company whose name must not show up in the file.
import { readFileSync } from 'node:fs'
import { test, expect, admin, coverCompany, createUser, signIn, userClient } from './fixtures'
import { unzipStored } from '../server/utils/exportZip'

const rand = () => Math.random().toString(36).slice(2, 8)

test('an owner downloads a ZIP of this company only', async ({ page, team }, testInfo) => {
  test.setTimeout(60_000)
  const stamp = `${Date.now()}-${rand()}`
  const mine = `Export Mine ${stamp}`
  const secret = `Export Secret ${stamp}`
  const number = 800000 + (Date.now() % 100000)
  let otherId = ''
  try {
    const { data: other, error: otherError } = await admin.from('organizations')
      .insert({ name: `E2E export other ${stamp}` }).select('id').single()
    if (otherError) throw otherError
    otherId = other.id
    await coverCompany(otherId)

    const secretCustomer = { name: secret, phone: '555-0199', email: 'secret@example.com', address: '1 Secret St' }
    const { error: secretRows } = await admin.from('customers').insert({
      org_id: otherId, id: `o-${stamp}`, deleted: false, data: { ...secretCustomer, notes: 'nope' },
    })
    expect(secretRows).toBeNull()
    expect((await admin.from('quotes').insert({
      org_id: otherId, id: `oq-${stamp}`, number: number + 1, deleted: false,
      data: { status: 'draft', customer: secretCustomer, options: [{ id: 's', tier: 'Best', name: secret, items: [{ id: 'sl', name: secret, qty: 1, price: 9 }] }] },
    })).error).toBeNull()
    expect((await admin.from('invoices').insert({
      org_id: otherId, id: `oi-${stamp}`, number: number + 2, deleted: false,
      data: { status: 'paid', total: 9, customer: secretCustomer, items: [{ id: 'si', name: 'Secret line', qty: 1, price: 9 }], payments: [{ id: 'sp', method: 'cash', amount: 9, at: '2026-01-01T00:00:00.000Z', by: 'x' }] },
    })).error).toBeNull()

    expect((await admin.from('customers').insert({
      org_id: team.orgId, id: `c-${stamp}`, deleted: false,
      data: { name: mine, phone: '+1 555 0100', email: 'mine@example.com', address: '9 Export Ave', notes: '=1+1', createdAt: '2026-01-02T15:04:05.000Z' },
    })).error).toBeNull()
    expect((await admin.from('customers').insert({
      org_id: team.orgId, id: `cd-${stamp}`, deleted: true, data: { name: `Export Deleted ${stamp}` },
    })).error).toBeNull()
    expect((await admin.from('catalog_items').insert({
      org_id: team.orgId, id: `cat-${stamp}`, position: 0, deleted: false,
      data: { name: `Export Spring ${stamp}`, category: 'Springs', price: 10.5, cost: 4, sku: 'SPR-1' },
    })).error).toBeNull()
    expect((await admin.from('quotes').insert({
      org_id: team.orgId, id: `q-${stamp}`, number, deleted: false,
      data: {
        status: 'approved', title: 'Export quote', customerId: `c-${stamp}`,
        customer: { name: mine, phone: '555', email: 'mine@example.com', address: '9 Export Ave' },
        options: [{ id: 'opt1', tier: 'Better', name: 'High-Cycle', items: [{ id: 'li1', name: 'Springs', qty: 2, price: 10.5, cost: 3 }] }],
        createdAt: '2026-02-03T00:00:00.000Z',
      },
    })).error).toBeNull()
    expect((await admin.from('jobs').insert({
      org_id: team.orgId, id: `j-${stamp}`, deleted: false,
      data: {
        status: 'scheduled', customer: { name: mine }, serviceAddress: '9 Export Ave',
        description: `Tune ${stamp}`, scheduledDate: '2026-04-05', quoteId: `q-${stamp}`,
        items: [{ id: 'ji', name: 'Springs', qty: 1, price: 21 }],
      },
    })).error).toBeNull()
    expect((await admin.from('invoices').insert({
      org_id: team.orgId, id: `i-${stamp}`, number: number + 3, deleted: false,
      data: {
        status: 'partial', total: 21, customer: { name: mine }, jobId: `j-${stamp}`,
        items: [{ id: 'ii', name: 'Springs', qty: 1, price: 21 }],
        payments: [{ id: 'p1', method: 'cash', amount: 10.5, at: '2026-03-04T12:00:00.000Z', by: 'owner' }],
      },
    })).error).toBeNull()
    expect((await admin.from('warranties').insert({
      org_id: team.orgId, id: `w-${stamp}`, deleted: false,
      data: {
        source: 'manual', customer: { name: mine }, startDate: '2026-04-05', optionName: 'High-Cycle',
        components: [{ key: 'springs', category: 'springs', label: 'Springs', termMonths: 60, lifetime: false, expiresAt: '2031-04-05', coverage: 'covered' }],
      },
    })).error).toBeNull()

    await page.goto('/settings')
    const button = page.getByRole('button', { name: 'Export my data' })
    await expect(button).toBeVisible()
    const downloadPromise = page.waitForEvent('download')
    await button.click()
    const download = await downloadPromise
    expect(download.suggestedFilename()).toMatch(/^squatchflow-data-\d{4}-\d{2}-\d{2}\.zip$/)
    const saved = testInfo.outputPath('export.zip')
    await download.saveAs(saved)
    const files = unzipStored(readFileSync(saved))
    expect(Object.keys(files).sort()).toEqual([
      'customers.csv', 'invoices.csv', 'jobs.csv', 'payments.csv', 'pricebook.csv', 'quote_lines.csv', 'quotes.csv', 'warranties.csv',
    ])
    const joined = Object.values(files).join('\n')
    expect(joined).not.toContain(secret)
    expect(joined).not.toContain(`Export Deleted ${stamp}`)
    expect(joined).not.toContain(otherId)
    expect(files['customers.csv']).toContain(mine)
    expect(files['customers.csv']).toContain("'=1+1")
    expect(files['customers.csv']!.charCodeAt(0)).toBe(0xfeff)
    expect(files['pricebook.csv']).toContain(`Export Spring ${stamp}`)
    expect(files['pricebook.csv']).toContain('10.50')
    expect(files['quote_lines.csv']).toContain('Better')
    expect(files['quote_lines.csv']).toContain('High-Cycle')
    expect(files['quote_lines.csv']).toContain('21.00')
    expect(files['jobs.csv']).toContain(`Tune ${stamp}`)
    expect(files['invoices.csv']).toContain('10.50')
    expect(files['payments.csv']).toContain('10.50')
    expect(files['payments.csv']).toContain('cash')
    expect(files['warranties.csv']).toContain('Springs')
    expect(files['warranties.csv']).toContain('2026-04-05')

    const { token } = await userClient(team.owner.email)
    const hijack = await page.request.get(`/api/export?orgId=${otherId}`, { headers: { Authorization: `Bearer ${token}` } })
    expect(hijack.status()).toBe(403)
    const own = await page.request.get(`/api/export?orgId=${team.orgId}`, { headers: { Authorization: `Bearer ${token}` } })
    expect(own.status()).toBe(200)
    expect(own.headers()['content-type']).toContain('application/zip')
    const exported = unzipStored(Buffer.from(await own.body()))
    expect(Object.values(exported).join('\n')).not.toContain(secret)
    expect(exported['customers.csv']).toContain(mine)
  } finally {
    if (otherId) await admin.from('organizations').delete().eq('id', otherId)
  }
})

test('a tech cannot export company data', async ({ page, browser, team }, info) => {
  test.setTimeout(60_000)
  const tech = await createUser(team, 'tech', `export-tech-${info.workerIndex}-${rand()}`)
  const { token } = await userClient(tech.email)
  const { defaultBrowserType: _browser, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  const techPage = await ctx.newPage()
  try {
    await signIn(techPage, tech.email)
    await techPage.goto('/settings')
    await expect(techPage.getByRole('heading', { name: 'Settings' })).toBeVisible()
    await expect(techPage.getByTestId('export-my-data')).toHaveCount(0)
    await expect(techPage.getByRole('button', { name: 'Export my data' })).toHaveCount(0)
    expect((await techPage.request.get('/api/export', { headers: { Authorization: `Bearer ${token}` } })).status()).toBe(403)
    expect((await page.request.get('/api/export')).status()).toBe(401)
  } finally {
    await ctx.close()
  }
})
