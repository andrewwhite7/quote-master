import { test, expect, admin, newQuote, dbQuote, pull, swipeLeft, skipServiceWorker } from './fixtures'

test.describe('editing', () => {
  test('a new quote is saved with a server-confirmed number', async ({ page, team }) => {
    const id = await newQuote(page)
    await page.getByPlaceholder('Jane Smith').fill('Number Check')
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Number Check')
    const row = await dbQuote(team.orgId, id)
    expect(row.number).toBeGreaterThanOrEqual(1001)
    await expect(page.getByRole('heading', { name: `Quote #${row.number}` })).toBeVisible()
  })

  // Regression: edits typed after a background sync were going to a detached
  // copy, so Present showed the old name and the edit never saved.
  test('renaming an option after a sync shows in Present and saves', async ({ page, team }) => {
    const id = await newQuote(page)
    await page.locator('.opt-ed .summary').first().click()
    const name = page.getByPlaceholder('e.g. Protect')
    await name.fill('First Rename')
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.options.map((o: { name: string }) => o.name)).toContain('First Rename')
    await pull(page)
    await page.waitForTimeout(1500) // let the pull finish; this is the moment the bug hit
    await name.fill('Second Rename')
    await page.getByRole('link', { name: 'Present' }).click()
    await page.getByRole('button', { name: /See all/ }).click()
    await expect(page.locator('.opt h3', { hasText: 'Second Rename' })).toBeVisible()
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.options.map((o: { name: string }) => o.name)).toContain('Second Rename')
  })

  test('option removal uses an in-app confirmation and actually removes it', async ({ page, team }) => {
    const id = await newQuote(page)
    await expect(page.locator('.opt-ed')).toHaveCount(3)
    await page.locator('.opt-ed .summary').first().click()
    await page.locator('.opt-ed').first().getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(page.getByRole('alertdialog', { name: 'Remove this option?' })).toBeVisible()
    await page.getByRole('button', { name: 'Remove option' }).click()
    await expect(page.locator('.opt-ed')).toHaveCount(2)
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.options.length).toBe(2)
  })

  const itemNames = async (orgId: string, id: string) =>
    (await dbQuote(orgId, id))?.data.options[0].items.map((i: { name: string }) => i.name) as string[] | undefined

  test('removing a line item offers Undo, and Undo brings it back after a reload', async ({ page, team }) => {
    const id = await newQuote(page)
    await page.locator('.opt-ed .summary').first().click()
    const first = page.locator('.opt-ed').first()
    await first.getByRole('button', { name: 'Add line item' }).click()
    await page.getByRole('button', { name: /Custom item/ }).click()
    await first.locator('.iname').nth(1).fill('Undo Me')
    await expect.poll(() => itemNames(team.orgId, id)).toContain('Undo Me')
    const before = await first.locator('.total').textContent()
    await expect(first.locator('.iname').nth(1)).toHaveValue('Undo Me')
    await first.locator('.item').nth(1).getByRole('button', { name: 'Remove item' }).click()
    await expect(first.locator('.iname').nth(1)).toHaveCount(0)
    await expect.poll(() => itemNames(team.orgId, id)).not.toContain('Undo Me')
    // The Undo toast rests above the Send / Present bar.
    const toast = page.locator('.app-toast')
    const action = page.locator('.actionbar')
    await expect.poll(async () => {
      const t = await toast.boundingBox()
      const b = await action.boundingBox()
      if (!t || !b) return -1
      return b.y - (t.y + t.height)
    }).toBeGreaterThanOrEqual(8)
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(first.locator('.iname').nth(1)).toHaveValue('Undo Me')
    await expect(first.locator('.total')).toHaveText(before!)
    await expect.poll(() => itemNames(team.orgId, id)).toContain('Undo Me')
    await page.reload()
    await page.locator('.opt-ed .summary').first().click()
    await expect(page.locator('.opt-ed').first().locator('.iname').nth(1)).toHaveValue('Undo Me')
  })

  test('a removed line item stays gone once the Undo toast expires', async ({ page, team }) => {
    const id = await newQuote(page)
    await page.locator('.opt-ed .summary').first().click()
    const first = page.locator('.opt-ed').first()
    await first.getByRole('button', { name: 'Add line item' }).click()
    await page.getByRole('button', { name: /Custom item/ }).click()
    await first.locator('.iname').nth(1).fill('Gone For Good')
    await expect.poll(() => itemNames(team.orgId, id)).toContain('Gone For Good')
    await first.locator('.item').nth(1).getByRole('button', { name: 'Remove item' }).click()
    const undo = page.getByRole('button', { name: 'Undo' })
    await expect(undo).toBeVisible()
    await expect(undo).toHaveCount(0, { timeout: 15_000 }) // toast lasts ~10s
    await page.reload()
    await expect.poll(() => itemNames(team.orgId, id)).not.toContain('Gone For Good')
    await page.locator('.opt-ed .summary').first().click()
    const names = await page.locator('.opt-ed').first().locator('.iname')
      .evaluateAll(els => els.map(e => (e as HTMLInputElement).value))
    expect(names).not.toContain('Gone For Good')
  })

  test('junk quote pricing is blocked while a named zero-dollar item is allowed', async ({ page }) => {
    await newQuote(page)
    await page.locator('.opt-ed .summary').first().click()
    const first = page.locator('.opt-ed').first()
    const price = first.locator('.nums .mini').nth(1).locator('input')
    await price.fill('-100')
    await expect(page.getByRole('alert').filter({ hasText: "Negative prices aren't allowed" })).toBeVisible()
    await page.getByRole('button', { name: 'Send' }).click()
    await expect(page.getByRole('heading', { name: 'Send quote' })).toHaveCount(0)

    await price.fill('0')
    await expect(page.getByRole('alert').filter({ hasText: "Negative prices aren't allowed" })).toHaveCount(0)
    await first.getByRole('button', { name: 'Remove item' }).first().click()
    await expect(page.getByRole('alert').filter({ hasText: 'Add at least one line item' })).toBeVisible()
  })
})

test.describe('deleting', () => {
  // A quote that has reached the database (deleting one that never synced
  // just removes it from the device; there's nothing to mark deleted).
  async function quoteNamed(page: import('@playwright/test').Page, orgId: string, name: string) {
    const id = await newQuote(page)
    await page.getByPlaceholder('Jane Smith').fill(name)
    await expect.poll(async () => (await dbQuote(orgId, id))?.customer_name).toBe(name)
    await page.goto('/quotes')
    return id
  }
  const row = (page: import('@playwright/test').Page, name: string) => page.locator('.qline', { hasText: name })

  test('swipe all the way deletes; a sync right after does not bring it back', async ({ page, team }) => {
    const id = await quoteNamed(page, team.orgId, 'Swipe Full')
    await swipeLeft(page, row(page, 'Swipe Full').locator('.swipe'), 0.8)
    await expect(page.getByRole('alertdialog', { name: /Delete quote/ })).toBeVisible()
    await page.getByRole('button', { name: 'Delete quote', exact: true }).click()
    await expect(row(page, 'Swipe Full')).toHaveCount(0)
    await expect(page.locator('.app-toast')).toContainText('deleted')
    await expect(page).toHaveURL('/quotes') // the swipe didn't open the quote
    await pull(page) // the race that used to resurrect deleted quotes
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.deleted).toBe(true)
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Quotes' })).toBeVisible()
    await expect(row(page, 'Swipe Full')).toHaveCount(0)
  })

  test('short swipe shows Delete; Undo brings it back', async ({ page, team }) => {
    const id = await quoteNamed(page, team.orgId, 'Swipe Short')
    await swipeLeft(page, row(page, 'Swipe Short').locator('.swipe'), 0.25)
    await expect(row(page, 'Swipe Short')).toHaveCount(1)
    await row(page, 'Swipe Short').locator('.action').click()
    await expect(page.getByRole('alertdialog', { name: /Delete quote/ })).toBeVisible()
    await page.getByRole('button', { name: 'Delete quote', exact: true }).click()
    await expect(row(page, 'Swipe Short')).toHaveCount(0)
    await page.locator('.app-toast').getByRole('button', { name: 'Undo' }).click()
    await expect(row(page, 'Swipe Short')).toHaveCount(1)
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.deleted).toBe(false)
  })

  test('Edit mode delete', async ({ page, team }) => {
    const id = await quoteNamed(page, team.orgId, 'Edit Mode')
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await row(page, 'Edit Mode').getByRole('button', { name: /Delete quote/ }).click()
    await page.getByRole('button', { name: 'Delete quote', exact: true }).click()
    await expect(row(page, 'Edit Mode')).toHaveCount(0)
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.deleted).toBe(true)
  })

  test('delete from inside a quote keeps its status and goes back to the list', async ({ page, team }) => {
    const id = await newQuote(page)
    await page.getByPlaceholder('Jane Smith').fill('From Editor')
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('From Editor')
    await page.getByRole('button', { name: 'More' }).click()
    await page.getByRole('button', { name: /Delete quote/ }).click()
    await expect(page.getByRole('alertdialog', { name: /Delete quote/ })).toBeVisible()
    await page.getByRole('button', { name: 'Delete quote', exact: true }).click()
    await expect(page).toHaveURL('/quotes')
    await expect(row(page, 'From Editor')).toHaveCount(0)
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.deleted).toBe(true)
    expect((await dbQuote(team.orgId, id))?.status).toBe('draft')
  })

  test('Recently deleted lists it and Restore brings it back', async ({ page, team }) => {
    const id = await quoteNamed(page, team.orgId, 'Restore Me')
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await row(page, 'Restore Me').getByRole('button', { name: /Delete quote/ }).click()
    await page.getByRole('button', { name: 'Delete quote', exact: true }).click()
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.deleted).toBe(true)
    await page.getByRole('link', { name: 'Recently deleted' }).click()
    const item = page.locator('.list-row', { hasText: 'Restore Me' })
    await item.getByRole('button', { name: 'Restore' }).click()
    await expect(item).toHaveCount(0)
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.deleted).toBe(false)
    await page.goto('/quotes')
    await expect(row(page, 'Restore Me')).toHaveCount(1)
  })

  test('a quote deleted a moment ago is already in Recently deleted', async ({ page, team }) => {
    await quoteNamed(page, team.orgId, 'Just Deleted')
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    await row(page, 'Just Deleted').getByRole('button', { name: /Delete quote/ }).click()
    await page.getByRole('button', { name: 'Delete quote', exact: true }).click()
    await page.getByRole('link', { name: 'Recently deleted' }).click() // no wait for the upload
    await expect(page.locator('.list-row', { hasText: 'Just Deleted' })).toBeVisible()
  })
})

test('quote title follows the customer name until you type your own', async ({ page, team }) => {
  const id = await newQuote(page)
  const title = page.getByRole('textbox', { name: 'Quote title' })
  await expect(title).toHaveValue('Spring Replacement') // no name yet: the template name
  await page.getByPlaceholder('Jane Smith').fill('Dana Reyes')
  await expect(title).toHaveValue('Dana Reyes’s quote')
  await title.fill('Back door springs')
  await page.getByPlaceholder('Jane Smith').fill('Dana R. Reyes')
  await expect(title).toHaveValue('Back door springs') // typed titles are never replaced
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.title).toBe('Back door springs')
})

test('Save uploads the quote and its new customer right away', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Save Button Person')
  await page.getByPlaceholder('469-555-0100').first().fill('214-555-0177')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  const saved = page.getByRole('button', { name: 'Saved', exact: true })
  await expect(saved).toBeVisible()
  // The check is an icon, and it draws from the offline bundle.
  expect(await saved.locator('.iconify').evaluate((el) => {
    const s = getComputedStyle(el)
    return (s.maskImage || s.webkitMaskImage) !== 'none' && el.getBoundingClientRect().width > 0
  })).toBe(true)
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Save Button Person')
  // The customer was saved now, without leaving the quote.
  await expect.poll(async () => (await admin.from('customers').select('data').eq('org_id', team.orgId).eq('id', `c_${id}`).maybeSingle()).data?.data.name).toBe('Save Button Person')
})

test('customer names have a visible 120-character limit and save without hidden truncation', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('A'.repeat(130))
  await expect(page.getByPlaceholder('Jane Smith')).toHaveValue('A'.repeat(120))
  await expect(page.getByText('120/120 characters')).toBeVisible()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.customer.name.length).toBe(120)
})

test('address field still works when suggestions are unavailable', async ({ page }) => {
  // The server says it has no Google key (or the request failed): the field
  // must stay an ordinary input, never an error.
  await page.route('**/api/address/suggestions*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ available: false, suggestions: [] }) }))
  await newQuote(page)
  const addr = page.getByPlaceholder('123 Main St, Garland')
  await addr.fill('742 Evergreen Terrace, Garland')
  await page.waitForTimeout(600)
  await expect(page.getByRole('listbox', { name: 'Address suggestions' })).toHaveCount(0)
  await expect(addr).toHaveValue('742 Evergreen Terrace, Garland')
})

test('address suggestions: picking one fills the field', async ({ page }) => {
  // The suggestion request is same-origin. A controlling worker hides it from
  // page.route on WebKit, so the list never opens.
  await skipServiceWorker(page)
  await page.route('**/api/address/suggestions*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ available: true, suggestions: [{ placeId: 'p1', text: '742 Evergreen Terrace, Garland, TX' }] }) }))
  await page.route('**/api/address/details*', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ available: true, address: '742 Evergreen Terrace, Garland, TX 75040' }) }))
  await newQuote(page)
  await page.getByPlaceholder('123 Main St, Garland').fill('742 Ever')
  await page.getByRole('option', { name: '742 Evergreen Terrace, Garland, TX' }).click()
  await expect(page.getByPlaceholder('123 Main St, Garland')).toHaveValue('742 Evergreen Terrace, Garland, TX 75040')
})

test('quote shows its valid-until date in the editor, Send sheet, and Present view', async ({ page }) => {
  await newQuote(page)
  await expect(page.getByTestId('valid-until')).toContainText('Valid until')
  await expect(page.locator('.topbar h1')).toHaveCSS('text-align', 'left')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText(/Customer can approve until/)).toBeVisible()
  await page.getByRole('button', { name: 'Cancel' }).first().click()
  await page.getByRole('link', { name: 'Present' }).click()
  await expect(page.locator('.valid-until').first()).toContainText('Valid until')
})

test('a draft or sent quote past its valid-until date shows Expired in the list', async ({ page, team }) => {
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Expiry Check Person')
  await page.goto('/quotes')
  await expect(page.locator('.qline', { hasText: 'Expiry Check Person' })).toBeVisible()
  // Wait until the name has finished uploading and the server row is still.
  // Backdating while that push is in flight lets the local copy win, and the
  // list never shows Expired.
  let updated = ''
  await expect.poll(async () => {
    const row = await dbQuote(team.orgId, id)
    const stable = !!row && row.customer_name === 'Expiry Check Person' && !!row.updated_at && row.updated_at === updated
    updated = row?.updated_at ?? ''
    return stable
  }, { timeout: 15_000 }).toBe(true)
  const row = (await dbQuote(team.orgId, id))!
  const at = new Date().toISOString()
  await admin.from('quotes').update({ data: { ...row.data, createdAt: new Date(Date.now() - 60 * 864e5).toISOString(), updatedAt: at }, updated_at: at } as never).eq('org_id', team.orgId).eq('id', id)
  await pull(page)
  await expect(page.locator('.qline', { hasText: 'Expiry Check Person' }).getByText('Expired')).toBeVisible({ timeout: 15_000 })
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
