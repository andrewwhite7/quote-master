import { test, expect, newQuote, dbQuote } from './fixtures'

test('a new quote is saved with a server-confirmed number', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Number Check')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Number Check')
  const row = await dbQuote(team.orgId, id)
  expect(row.number).toBeGreaterThanOrEqual(1001)
  await expect(page.getByRole('heading', { name: `Quote #${row.number}` })).toBeVisible()
})

test('changing the warranty badge keeps a term bullet in the editor and hides it on the customer page', async ({ page }) => {
  await newQuote(page)
  await expect(page).toHaveTitle('SquatchFlow')
  const back = page.getByRole('link', { name: 'Quotes', exact: true })
  expect(await back.locator('.iconify').evaluate((el) => {
    const s = getComputedStyle(el)
    return (s.maskImage || s.webkitMaskImage) !== 'none' && el.getBoundingClientRect().width > 0
  })).toBe(true)

  const opt = page.locator('.opt-ed').first()
  await opt.locator('.summary').click()
  await opt.getByRole('button', { name: 'Add bullet' }).click()
  await opt.getByRole('textbox', { name: 'Feature bullet' }).last().fill('2-year warranty')
  await opt.getByRole('group', { name: 'Warranty' }).getByRole('button', { name: '5-year spring warranty' }).click()
  const bullets = await opt.getByRole('textbox', { name: 'Feature bullet' }).evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value))
  expect(bullets).toContain('2-year warranty')
  await expect(opt.getByText('Hidden from customer: the warranty badge shows the term')).toBeVisible()
  await expect(opt.getByRole('button', { name: 'Remove bullet' })).toBeVisible()
  await expect(opt.locator('.w')).toContainText('5-year spring warranty')

  await page.getByRole('link', { name: 'Present' }).click()
  await page.getByRole('button', { name: /See all/ }).click()
  const standard = page.locator('article.opt', { has: page.getByRole('heading', { name: 'Standard', exact: true }) })
  await expect(standard).toContainText('5-year spring warranty')
  await expect(standard).not.toContainText('2-year warranty')
})
