// WebKit / iPhone & iPad coverage for #70 and the IndexedDB offline store (#208).
// Chromium already runs the untagged happy paths; these tags put the same
// field risks on the device projects.
import { test, expect, admin, newQuote, dbQuote, skipServiceWorker, confirmClosedDay } from './fixtures'
import { idbRows } from './localData'
import type { Page } from '@playwright/test'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP8z8Dwn4EIwDiqEAACqAABL2dWJwAAAABJRU5ErkJggg==', 'base64')
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const rand = () => Math.random().toString(36).slice(2, 8)

async function directJob(page: Page, name: string) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder(/Broken spring/).fill('Diagnostic visit')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('99')
  await page.locator('#job-date').fill(day(new Date()))
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  return page.url().split('/jobs/')[1]!
}

async function choosePhoto(page: Page, file: { name: string, mimeType: string, buffer: Buffer } = { name: 'door.png', mimeType: 'image/png', buffer: PNG }) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Add photos' }).click()
  await (await chooser).setFiles(file)
}

/** Offline reload needs the worker in control and the shell already cached. */
async function readyForOfflineReload(page: Page) {
  await page.waitForFunction(async () => !!(await navigator.serviceWorker?.ready)?.active, null, { timeout: 15_000 })
  if (!(await page.evaluate(() => !!navigator.serviceWorker?.controller))) {
    await page.reload()
    await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
  }
}

for (const tag of ['@iphone', '@ipad'] as const) {
  test(`offline IndexedDB edit survives a reload ${tag}`, { tag }, async ({ page, context, team }) => {
    const id = await newQuote(page)
    await page.getByPlaceholder('Jane Smith').fill('Garage Reload')
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name).toBe('Garage Reload')
    await readyForOfflineReload(page)
    await expect(page.getByPlaceholder('Jane Smith')).toHaveValue('Garage Reload')

    await context.setOffline(true)
    await page.getByPlaceholder('Jane Smith').fill('Typed Offline')
    await expect.poll(async () => Object.values(await idbRows(page)).some((v) => v.includes('Typed Offline'))).toBe(true)

    await page.reload()
    await expect(page.getByPlaceholder('Jane Smith')).toHaveValue('Typed Offline')
    await context.setOffline(false)
    await page.evaluate(() => dispatchEvent(new Event('online')))
    await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name, { timeout: 15_000 }).toBe('Typed Offline')
  })

  test(`job photo uploads and survives a reload ${tag}`, { tag }, async ({ page }) => {
    await directJob(page, `Photo Job ${rand()}`)
    await choosePhoto(page)
    await expect(page.locator('.photo-alert')).toHaveCount(0)
    await expect(page.locator('.photo-state.uploaded')).toBeVisible({ timeout: 25_000 })
    await page.reload()
    await expect(page.locator('.photo-card img')).toBeVisible({ timeout: 15_000 })
    await expect(page.locator('.photo-state.uploaded')).toBeVisible()
  })

  test(`iPhone photo with a blank MIME type still uploads ${tag}`, { tag }, async ({ page }) => {
    await directJob(page, `Blank Mime ${rand()}`)
    // Safari and WKWebView often omit File.type for a camera shot. Storage
    // refuses application/octet-stream, so the chip never reaches Uploaded.
    await choosePhoto(page, { name: 'IMG_0001.PNG', mimeType: '', buffer: PNG })
    await expect(page.locator('.photo-alert')).toHaveCount(0)
    await expect(page.locator('.photo-state.uploaded')).toBeVisible({ timeout: 25_000 })
  })

  test(`address suggestions fill the field ${tag}`, { tag }, async ({ page }) => {
    await skipServiceWorker(page)
    await page.route('**/api/address/suggestions*', (r) => r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ available: true, suggestions: [{ placeId: 'p1', text: '742 Evergreen Terrace, Garland, TX' }] }),
    }))
    await page.route('**/api/address/details*', (r) => r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ available: true, address: '742 Evergreen Terrace, Garland, TX 75040' }),
    }))
    await newQuote(page)
    const field = page.getByPlaceholder('123 Main St, Garland')
    await field.fill('742 Ever')
    const option = page.getByRole('option', { name: '742 Evergreen Terrace, Garland, TX' })
    await expect(option).toBeVisible()
    // Finger tap, not a mouse click: iOS blurs the field on touch and can
    // delay the click until after a short blur timer would have closed the list.
    await option.tap()
    await expect(field).toHaveValue('742 Evergreen Terrace, Garland, TX 75040')
  })

  test(`address suggestion still fills after the field blurs mid-tap ${tag}`, { tag }, async ({ page }) => {
    await skipServiceWorker(page)
    await page.route('**/api/address/suggestions*', (r) => r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ available: true, suggestions: [{ placeId: 'p1', text: '742 Evergreen Terrace, Garland, TX' }] }),
    }))
    await page.route('**/api/address/details*', (r) => r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ available: true, address: '742 Evergreen Terrace, Garland, TX 75040' }),
    }))
    await newQuote(page)
    const field = page.getByPlaceholder('123 Main St, Garland')
    await field.fill('742 Ever')
    const option = page.getByRole('option', { name: '742 Evergreen Terrace, Garland, TX' })
    await expect(option).toBeVisible()
    await option.dispatchEvent('pointerdown', { pointerType: 'touch' })
    await field.evaluate((el) => (el as HTMLInputElement).blur())
    await page.waitForTimeout(200)
    await option.dispatchEvent('pointerup', { pointerType: 'touch' })
    await expect(field).toHaveValue('742 Evergreen Terrace, Garland, TX 75040')
  })

  test(`brand color saves to the company ${tag}`, { tag }, async ({ page, team }) => {
    await page.goto('/settings')
    await expect(page.getByRole('group', { name: 'Brand color' })).toBeVisible()
    await page.getByRole('group', { name: 'Brand color' }).locator('[data-brand="teal"]').click()
    await expect(page.getByRole('group', { name: 'Brand color' }).locator('[data-brand="teal"]')).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => {
      const row = (await admin.from('organizations').select('settings').eq('id', team.orgId).single()).data
      return (row?.settings as { brand?: string } | undefined)?.brand
    }, { timeout: 15_000 }).toBe('teal')
  })
}
