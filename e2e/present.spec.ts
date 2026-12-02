import { test, expect, newQuote, dbQuote } from './fixtures'

test('customer approves and signs on the device', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Signer Person')
  await page.getByRole('link', { name: 'Present' }).click()
  await page.getByRole('button', { name: /See all/ }).click()
  await expect(page.getByRole('button', { name: 'Choose an option' })).toBeDisabled() // nothing picked for them
  await page.locator('article.opt', { has: page.getByRole('heading', { name: 'High-Cycle', exact: true }) }).click()
  await page.getByRole('button', { name: /^Approve \$/ }).click()
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('Signer Person')
  const pad = page.locator('canvas.sig')
  const b = (await pad.boundingBox())!
  await page.mouse.move(b.x + 20, b.y + 40)
  await page.mouse.down()
  await page.mouse.move(b.x + 160, b.y + 90, { steps: 8 })
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Approve & sign' })).toBeDisabled() // consent first
  await page.locator('.consent input').check()
  await page.getByRole('button', { name: 'Approve & sign' }).click()
  await expect(page.getByText('Approved by Signer Person')).toBeVisible()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.status).toBe('approved')
  const row = await dbQuote(team.orgId, id)
  expect(row.data.approval.signature).toMatch(/^data:image\/png;base64,/)
  expect(row.data.approval).toMatchObject({ via: 'device', consent: expect.stringMatching(/sign electronically/), hash: expect.stringMatching(/^[0-9a-f]{64}$/) })
})

