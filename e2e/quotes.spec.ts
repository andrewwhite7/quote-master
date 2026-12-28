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
  // Every row has a remove, not only the one the warranty badge hides.
  await expect(opt.getByRole('button', { name: 'Remove bullet' })).toHaveCount(bullets.length)
  const hidden = opt.locator('.feat-row', { hasText: 'Hidden from customer: the warranty badge shows the term' })
  await expect(hidden.getByRole('button', { name: 'Remove bullet' })).toBeVisible()
  await expect(opt.locator('.feat-note')).toHaveCount(1)
  await expect(opt.locator('.w')).toContainText('5-year spring warranty')

  await page.getByRole('link', { name: 'Present' }).click()
  await page.getByRole('button', { name: /See all|Compare all/ }).click()
  const standard = page.locator('article.opt', { has: page.getByRole('heading', { name: 'Standard', exact: true }) })
  await expect(standard).toContainText('5-year spring warranty')
  await expect(standard).not.toContainText('2-year warranty')
})

test('every bullet removes with one tap at 375px, and Undo restores a quick-add bullet', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await newQuote(page)
  const opt = page.locator('.opt-ed').first()
  await opt.locator('.summary').click()

  const bullets = () => opt.getByRole('textbox', { name: 'Feature bullet' })
  const removeBtns = () => opt.getByRole('button', { name: 'Remove bullet' })
  const values = () => bullets().evaluateAll((els) => (els as HTMLInputElement[]).map((el) => el.value))
  // The toast and the Send / Present bar cover the bottom of a phone. Scroll the
  // X to the middle of the screen so the tap lands on it.
  const clickRemove = async (i: number) => {
    const btn = removeBtns().nth(i)
    await btn.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await btn.click()
  }

  const before = await bullets().count()
  await expect(removeBtns()).toHaveCount(before)

  // A blank row from Add bullet has an X, and removing it does not offer Undo.
  await opt.getByRole('button', { name: 'Add bullet' }).click()
  await expect(bullets()).toHaveCount(before + 1)
  await expect(removeBtns()).toHaveCount(before + 1)
  await clickRemove(before)
  await expect(bullets()).toHaveCount(before)
  await expect(page.locator('.app-toast', { hasText: 'Bullet removed' })).toHaveCount(0)

  await opt.getByRole('button', { name: 'Add bullet' }).click()
  await expect(bullets()).toHaveCount(before + 1)
  await bullets().last().fill('Haul-away included')

  const chip = opt.getByTestId('bullet-chip').first()
  await expect(chip).toBeVisible()
  await chip.scrollIntoViewIfNeeded()
  const beforeChip = await values()
  await chip.click()
  let chipText = ''
  await expect.poll(async () => {
    chipText = (await values()).find((v) => !beforeChip.includes(v)) ?? ''
    return chipText
  }).not.toBe('')
  expect(await values()).toContain('Haul-away included')

  const x = await removeBtns().first().boundingBox()
  expect(x!.width).toBeGreaterThanOrEqual(44)
  expect(x!.height).toBeGreaterThanOrEqual(44)
  const overflows = async () => opt.locator('.feat').evaluateAll((rows) =>
    rows.some((el) => el.getBoundingClientRect().right > window.innerWidth + 1))
  expect(await overflows()).toBe(false)

  const typedAt = (await values()).indexOf('Haul-away included')
  await clickRemove(typedAt)
  await expect.poll(async () => (await values()).includes('Haul-away included')).toBe(false)
  await expect(page.locator('.app-toast', { hasText: 'Bullet removed' })).toBeVisible()

  const chipAt = (await values()).indexOf(chipText)
  expect(chipAt).toBeGreaterThanOrEqual(0)
  await clickRemove(chipAt)
  await expect.poll(async () => (await values()).includes(chipText)).toBe(false)

  // A toast that is still leaving can leave a second Undo in the DOM. The latest one is this bullet.
  await page.locator('.app-toast', { hasText: 'Bullet removed' }).last().getByRole('button', { name: 'Undo', exact: true }).click()
  await expect.poll(async () => (await values()).indexOf(chipText)).toBe(chipAt)
  expect(await values()).not.toContain('Haul-away included')

  // The same row still fits when the phone is a little narrower than 375.
  await page.setViewportSize({ width: 320, height: 700 })
  expect(await overflows()).toBe(false)
  const narrow = await removeBtns().first().boundingBox()
  expect(narrow!.width).toBeGreaterThanOrEqual(44)
  expect(narrow!.height).toBeGreaterThanOrEqual(44)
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
