import { test, expect, newQuote, dbQuote } from './fixtures'

test('a new quote is saved with a server-confirmed number', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Number Check')
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Number Check')
  const row = await dbQuote(team.orgId, id)
  expect(row.number).toBeGreaterThanOrEqual(1001)
  await expect(page.getByRole('heading', { name: `Quote #${row.number}` })).toBeVisible()
})

test('the Undo toast rests above the Send / Present bar', async ({ page }) => {
  await newQuote(page)
  await page.locator('.opt-ed .summary').first().click()
  const first = page.locator('.opt-ed').first()
  await first.getByRole('button', { name: 'Add line item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await first.locator('.iname').nth(1).fill('Undo Me')
  await expect(first.locator('.iname').nth(1)).toHaveValue('Undo Me')
  await first.locator('.item').nth(1).getByRole('button', { name: 'Remove item' }).click()
  const toast = page.locator('.app-toast')
  const action = page.locator('.actionbar')
  await expect(toast).toBeVisible()
  await expect.poll(async () => {
    const t = await toast.boundingBox()
    const b = await action.boundingBox()
    if (!t || !b) return -1
    return b.y - (t.y + t.height)
  }).toBeGreaterThanOrEqual(8)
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

test('Duplicate quote opens the copy as its own page, not the original', async ({ page }) => {
  const a = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Original Customer')
  await page.getByRole('button', { name: /More/i }).first().click()
  await page.getByRole('button', { name: /Duplicate quote/ }).click()
  await expect(page).toHaveURL(/\/q\/.+/)
  await expect.poll(() => page.url().split('/q/')[1]).not.toBe(a)
  // A reused component would keep the original's local state; the copy starts fresh.
  await expect(page.getByRole('heading', { name: /Quote #/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /Duplicate quote/ })).toBeHidden()
})
