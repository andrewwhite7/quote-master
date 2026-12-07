// Customer links: send → customer views → customer signs → it comes back.
import { test, expect, admin, newQuote, dbQuote, pull, sendLink, customerPhone, signAndApprove } from './fixtures'

const linkRow = async (token: string) => (await admin.from('quote_links').select('*').eq('token', token).single()).data

test('customer approves and signs from the link; it comes back to the app with a full record', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Link Signer')
  const url = await sendLink(page)
  const token = url.split('/s/')[1]!

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Link Signer')).toBeVisible()

  const row = await dbQuote(team.orgId, id)
  expect(row.status).toBe('approved')
  const { data: autoJobs } = await admin.from('jobs').select('id,data').eq('org_id', team.orgId).eq('deleted', false).eq('data->>quoteId', id)
  expect(autoJobs).toHaveLength(1)
  expect(autoJobs![0]!.data).toMatchObject({ scheduledDate: '', assigneeId: '', quoteId: id })
  const { data: autoInvoices } = await admin.from('invoices').select('id').eq('org_id', team.orgId).eq('deleted', false).eq('data->>quoteId', id)
  expect(autoInvoices).toEqual([])
  const a = row.data.approval
  expect(a).toMatchObject({ via: 'link', signedName: 'Link Signer', hash: (await linkRow(token)).snapshot_hash })
  expect(a.signature).toMatch(/^data:image\/png;base64,/)
  expect(a.consent).toMatch(/sign electronically/)
  expect(a.total).toBeGreaterThan(0)
  const { data: ev } = await admin.from('quote_events').select('type, ip, user_agent, detail').eq('token', token).eq('type', 'approved')
  expect(ev).toHaveLength(1)
  expect(ev![0]!.user_agent).toBeTruthy()

  // The tech's app shows it.
  await page.goto(`/q/${id}`)
  await expect(async () => {
    await pull(page)
    await expect(page.getByText('signed from their link')).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 15_000 })

  // Can't approve twice.
  await customer.reload()
  await expect(customer.getByText('Approved by Link Signer')).toBeVisible()
  const again = await customer.request.post(`/api/public/q/${token}/approve`, { data: { optionId: a.optionId, addOnIds: [], signedName: 'Someone Else', signature: a.signature, consent: true, hash: a.hash } })
  expect(again.status()).toBe(409)
})
