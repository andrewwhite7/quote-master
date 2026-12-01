import { test, expect, newQuote, dbQuote } from './fixtures'

test('customer approves and signs on the device', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Signer Person')
  await page.getByRole('link', { name: 'Present' }).click()
  await page.getByRole('button', { name: /See all/ }).click()
  await page.getByRole('button', { name: /^Approve/ }).click()
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('Signer Person')
  const pad = page.locator('canvas.sig')
  const b = (await pad.boundingBox())!
  await page.mouse.move(b.x + 20, b.y + 40)
  await page.mouse.down()
  await page.mouse.move(b.x + 160, b.y + 90, { steps: 8 })
  await page.mouse.up()
  await page.getByRole('button', { name: 'Approve & sign' }).click()
  await expect(page.getByText('Approved by Signer Person')).toBeVisible()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.status).toBe('approved')
  const row = await dbQuote(team.orgId, id)
  expect(row.data.approval.signature).toMatch(/^data:image\/png;base64,/)
})

test('shared customer link: opens without an account and never includes your costs', async ({ page, browser }) => {
  await page.addInitScript(() => {
    // Capture what "Share" would send instead of opening the share sheet.
    Object.defineProperty(navigator, 'share', { value: async (d: ShareData) => { (window as unknown as { __shared: ShareData }).__shared = d }, configurable: true })
  })
  await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Link Customer')
  await page.getByPlaceholder('469-555-0100').fill('469-555-0177')
  await page.getByRole('button', { name: 'Send' }).click()
  await page.getByRole('button', { name: /Share or copy link/ }).click()
  const url = await page.waitForFunction(() => (window as unknown as { __shared?: ShareData }).__shared?.url).then((h) => h.jsonValue() as Promise<string>)
  expect(url).toContain('/view#')

  // Decode the link the way the customer's phone would, in a browser with no account.
  const customer = await (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage()
  await customer.goto(url)
  await expect(customer.getByText('Prepared for Link Customer')).toBeVisible()
  const payload = await customer.evaluate(async (hash) => {
    const b = atob(hash.replace(/-/g, '+').replace(/_/g, '/'))
    const bytes = Uint8Array.from(b, (c) => c.charCodeAt(0))
    const out = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    return new Response(out).text()
  }, new URL(url).hash.slice(1))
  expect(payload).not.toMatch(/"cost"/)
  expect(payload).toContain('Link Customer')
  expect(payload).not.toContain('469-555-0177') // customer phone stays out of the link
})
