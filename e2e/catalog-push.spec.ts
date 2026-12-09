// Changing a pricebook price asks before it overwrites a price the owner typed
// on a draft or a template. Lines still at the old catalog price update on
// their own. Sent quotes are not in the list.
import type { Page } from '@playwright/test'
import { test, expect, newQuote, dbQuote, admin } from './fixtures'

const PAIR = 'Standard Springs - Pair'
const HIGH = 'High-Cycle Springs - Pair'

async function dbRow(table: 'templates' | 'catalog_items', orgId: string, id: string) {
  const { data } = await admin.from(table).select('data').eq('org_id', orgId).eq('id', id).maybeSingle()
  return data?.data as { options?: { items?: { name: string, price: number }[] }[], variants?: { name: string, price: number }[], price?: number } | undefined
}

function priceOf(data: { options?: { items?: { name: string, price: number }[] }[] } | undefined, name: string) {
  for (const option of data?.options ?? []) {
    const line = option.items?.find((item) => item.name === name)
    if (line) return line.price
  }
  return undefined
}

async function setOpenPrice(page: Page, amount: string) {
  const opt = page.locator('.opt-ed').first()
  if (!(await opt.locator('.body').isVisible())) await opt.locator('.summary').click()
  const input = opt.locator('.item').first().locator('label.mini', { hasText: 'Price' }).locator('input')
  await input.fill(amount)
  await input.blur()
}

test('the price push lists hand-set draft and template lines and overwrites only the ones that are checked', async ({ page, team }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 375, height: 812 })
  const stray: string[] = []
  let dialogMode: 'fail' | 'accept' = 'fail'
  page.on('dialog', async (dialog) => {
    if (dialogMode === 'fail') {
      stray.push(dialog.message())
      await dialog.dismiss()
      return
    }
    expect(dialog.message()).toContain('Door Install Labor - 16x7 Double')
    expect(dialog.message()).toContain('Sent and approved quotes are never changed')
    await dialog.accept()
  })

  await page.goto('/settings')
  await page.getByRole('group', { name: 'Appearance' }).getByRole('button', { name: 'Dark', exact: true }).click()
  await expect(page.locator('html')).toHaveClass(/dark/)

  // Catalog-price draft first, while the template line is still $799.
  const catalogId = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Catalog Price Customer')
  await expect.poll(async () => priceOf((await dbQuote(team.orgId, catalogId))?.data, PAIR), { timeout: 20_000 }).toBe(799)

  const handId = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Hand Set Customer')
  await setOpenPrice(page, '750')
  await expect.poll(async () => priceOf((await dbQuote(team.orgId, handId))?.data, PAIR), { timeout: 20_000 }).toBe(750)
  const handNumber = Number((await page.getByRole('heading', { name: /Quote #/ }).innerText()).match(/#(\d+)/)![1])

  const sentId = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Sent Custom Customer')
  await setOpenPrice(page, '700')
  await expect.poll(async () => priceOf((await dbQuote(team.orgId, sentId))?.data, PAIR), { timeout: 20_000 }).toBe(700)
  await page.getByRole('button', { name: 'Mark sent', exact: true }).click()
  await expect.poll(async () => (await dbQuote(team.orgId, sentId))?.status).toBe('sent')

  await page.goto('/templates/tpl-springs')
  await setOpenPrice(page, '700')
  await expect.poll(async () => priceOf(await dbRow('templates', team.orgId, 'tpl-springs'), PAIR), { timeout: 20_000 }).toBe(700)

  await page.goto('/pricebook')
  await page.getByPlaceholder('Search items').fill('Standard Springs')
  await page.getByRole('button', { name: /Standard Springs/ }).click()
  await page.getByRole('textbox', { name: 'Price' }).first().fill('801')
  await page.getByRole('button', { name: 'Save', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: 'Custom prices' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText(`Quote #${handNumber} · Hand Set Customer`, { exact: true })).toBeVisible()
  await expect(dialog.getByText('Template · Spring Replacement', { exact: true })).toBeVisible()
  await expect(dialog.getByText('$750', { exact: true })).toBeVisible()
  await expect(dialog.getByText('$700', { exact: true })).toBeVisible()
  await expect(dialog.getByText('$801', { exact: true })).toHaveCount(2)
  await expect(dialog.getByText('Catalog Price Customer')).toHaveCount(0)
  await expect(dialog.getByText('Sent Custom Customer')).toHaveCount(0)
  await expect(dialog.getByText(/Sent and approved quotes are never changed/)).toBeVisible()
  await expect(dialog.getByText(/templates/i).first()).toBeVisible()

  const handBox = dialog.getByRole('checkbox', { name: /Hand Set Customer/ })
  const templateBox = dialog.getByRole('checkbox', { name: /Spring Replacement/ })
  const selectAll = dialog.getByRole('checkbox', { name: 'Overwrite all custom prices' })
  await expect(handBox).not.toBeChecked()
  await expect(templateBox).not.toBeChecked()
  await selectAll.click()
  await expect(handBox).toBeChecked()
  await expect(templateBox).toBeChecked()
  await expect(selectAll).toBeChecked()
  await selectAll.click()
  await expect(handBox).not.toBeChecked()
  await expect(templateBox).not.toBeChecked()

  const sheet = dialog.locator('.sheet')
  const box = (await sheet.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(376)
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow).toBeLessThanOrEqual(1)
  expect(await sheet.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(26, 37, 64)')
  expect(await dialog.getByRole('heading', { name: 'Custom prices' }).evaluate((el) => getComputedStyle(el).color)).toBe('rgb(241, 245, 249)')
  for (const name of ['Update drafts and templates', 'Cancel']) {
    expect((await dialog.getByRole('button', { name, exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  const selectHit = await selectAll.evaluate((el) => el.closest('[data-slot="root"]')!.getBoundingClientRect().height)
  expect(selectHit).toBeGreaterThanOrEqual(44)

  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Edit item' })).toBeVisible()
  expect(stray).toEqual([])
  expect((await dbRow('catalog_items', team.orgId, 'spr-1'))?.variants?.find((variant) => variant.name === 'Pair')?.price).toBe(799)
  expect(priceOf((await dbQuote(team.orgId, handId))?.data, PAIR)).toBe(750)
  expect(priceOf(await dbRow('templates', team.orgId, 'tpl-springs'), PAIR)).toBe(700)

  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).toBeVisible()
  await handBox.check()
  await expect(templateBox).not.toBeChecked()
  await expect(selectAll).toBeChecked({ indeterminate: true })
  await dialog.getByRole('button', { name: 'Update drafts and templates', exact: true }).click()
  await expect(dialog).toHaveCount(0)

  await expect.poll(async () => {
    const hand = priceOf((await dbQuote(team.orgId, handId))?.data, PAIR)
    const catalog = priceOf((await dbQuote(team.orgId, catalogId))?.data, PAIR)
    const sent = priceOf((await dbQuote(team.orgId, sentId))?.data, PAIR)
    const tpl = priceOf(await dbRow('templates', team.orgId, 'tpl-springs'), PAIR)
    const high = priceOf((await dbQuote(team.orgId, handId))?.data, HIGH)
    const pair = (await dbRow('catalog_items', team.orgId, 'spr-1'))?.variants?.find((variant) => variant.name === 'Pair')?.price
    const single = (await dbRow('catalog_items', team.orgId, 'spr-1'))?.variants?.find((variant) => variant.name === 'Single')?.price
    return [hand, catalog, sent, tpl, high, pair, single].join(',')
  }, { timeout: 20_000 }).toBe('801,801,700,700,1149,801,699')
  expect(stray).toEqual([])

  // Nothing was typed on this item, so the push stays the old confirm.
  dialogMode = 'accept'
  await page.goto('/pricebook')
  await page.getByPlaceholder('Search items').fill('Door Install Labor')
  await page.getByRole('button', { name: /Door Install Labor/ }).click()
  await page.locator('.sheet .prices input').first().fill('710')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Custom prices' })).toHaveCount(0)
  await expect.poll(async () => {
    const data = await dbRow('templates', team.orgId, 'tpl-doors')
    for (const option of data?.options ?? []) {
      const line = option.items?.find((item) => item.name === 'Door Install Labor - 16x7 Double')
      if (line) return line.price
    }
    return undefined
  }).toBe(710)
  expect(stray).toEqual([])
})
