// Customer links: send → customer views → customer signs → it comes back.
import type { Browser, Page } from '@playwright/test'
import { test, expect, admin, newQuote, dbQuote, pull } from './fixtures'

/** Open Send and capture the link the Share button would send. */
async function sendLink(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: async (d: ShareData) => { (window as unknown as { __shared: ShareData }).__shared = d }, configurable: true })
  })
  await page.reload()
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Link ready')).toBeVisible({ timeout: 15_000 })
  await page.getByRole('button', { name: /Share or copy link/ }).click()
  const handle = await page.waitForFunction(() => (window as unknown as { __shared?: ShareData }).__shared?.url)
  return await handle.jsonValue() as string
}

async function customerPhone(browser: Browser, use: Record<string, unknown>) {
  // A stranger's phone: no account, no saved data.
  return (await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })).newPage()
}

async function signAndApprove(page: Page) {
  // Links open on the side-by-side view; the in-person walkthrough needs a tap first.
  const approveBtn = page.getByRole('button', { name: /^Approve \$/ })
  await expect(approveBtn.or(page.getByRole('button', { name: /See all/ })).first()).toBeVisible()
  if (!(await approveBtn.isVisible())) await page.getByRole('button', { name: /See all/ }).click()
  await approveBtn.click()
  const approve = page.getByRole('button', { name: 'Approve & sign' })
  await expect(approve).toBeDisabled() // no signature, no consent yet
  const pad = page.locator('canvas.sig')
  const b = (await pad.boundingBox())!
  await page.mouse.move(b.x + 20, b.y + 40)
  await page.mouse.down()
  await page.mouse.move(b.x + 180, b.y + 100, { steps: 8 })
  await page.mouse.up()
  await expect(approve).toBeDisabled() // still needs consent
  await page.locator('.consent input').check()
  await approve.click()
}

const linkRow = async (token: string) => (await admin.from('quote_links').select('*').eq('token', token).single()).data

test('send a link → customer views it → you see "Viewed"', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Viewer Person')
  await page.getByPlaceholder('469-555-0100').fill('469-555-0188')
  const url = await sendLink(page)
  expect(url).toMatch(/\/s\/[A-Za-z0-9_-]{20,}$/)
  const token = url.split('/s/')[1]!

  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await expect(customer.getByText('Prepared for Viewer Person')).toBeVisible()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.view_count).toBe(1)

  // Opening again right away doesn't double count; you opening it doesn't count.
  await customer.reload()
  await expect(customer.getByText('Prepared for Viewer Person')).toBeVisible()
  await page.goto(url)
  await expect(page.getByText('Prepared for Viewer Person')).toBeVisible()
  await page.waitForTimeout(1000)
  expect((await linkRow(token)).view_count).toBe(1)

  // Back in the app.
  await page.goto(`/q/${id}`)
  await expect(async () => {
    await pull(page)
    await expect(page.getByText(/Viewed\s*1×/)).toBeVisible({ timeout: 1500 })
  }).toPass({ timeout: 15_000 })
  await page.goto('/')
  await expect(page.locator('.qline', { hasText: 'Viewer Person' }).getByText(/Viewed 1×/)).toBeVisible()
})

test('what the customer receives has no costs and no phone/email', async ({ page, request }) => {
  await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Private Person')
  await page.getByPlaceholder('469-555-0100').fill('469-555-0177')
  await page.getByPlaceholder('jane@email.com').fill('private@example.com')
  const url = await sendLink(page)
  const res = await request.get(`/api/public/q/${url.split('/s/')[1]}?preview=1`)
  const text = await res.text()
  expect(res.ok()).toBe(true)
  expect(text).toContain('Private Person')
  expect(text).not.toMatch(/"cost"/)
  expect(text).not.toContain('469-555-0177')
  expect(text).not.toContain('private@example.com')
})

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

test('a device that hadn’t seen the approval can’t erase it by saving its copy', async ({ page, browser, team }, info) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Race Signer')
  const url = await sendLink(page)

  await page.context().setOffline(true) // this device won't hear about the approval
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await signAndApprove(customer)
  await expect(customer.getByText('Approved by Race Signer')).toBeVisible()

  await page.getByRole('textbox', { name: 'Note to customer' }).fill('Edited before hearing about the approval')
  await page.context().setOffline(false)
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note).toBe('Edited before hearing about the approval')
  const row = await dbQuote(team.orgId, id)
  expect(row.data.approval?.signedName).toBe('Race Signer')
  expect(row.status).toBe('approved')
})

test('if you change and resend a quote while it’s open, the customer is asked to reload', async ({ page, browser }, info) => {
  await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Changed Mind')
  const url = await sendLink(page)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const customer = await customerPhone(browser, use)
  await customer.goto(url)
  await expect(customer.getByText('Prepared for Changed Mind')).toBeVisible()

  await page.getByRole('textbox', { name: 'Note to customer' }).fill('New price after a second look')
  expect(await sendLink(page)).toBe(url) // same link, new version

  await signAndApprove(customer)
  await expect(customer.getByText('Reload the page')).toBeVisible()
  await customer.reload()
  await expect(customer.getByText('New price after a second look')).toBeVisible()
})

test('bad or unknown links show a clear message', async ({ page }) => {
  await page.goto('/s/not-a-real-token-1234567')
  await expect(page.getByText('We couldn’t find this quote')).toBeVisible()
})
