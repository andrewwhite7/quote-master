import { test, expect, admin, newQuote, sendLink, customerPhone, createUser } from './fixtures'
import type { Page } from '@playwright/test'

// Company logo (Settings) and brand color on the customer's pages (phase 3).

const settings = async (orgId: string) => (await admin.from('organizations').select('settings').eq('id', orgId).single()).data!.settings as Record<string, unknown>
const setSettings = (orgId: string, s: Record<string, unknown>) => admin.from('organizations').update({ settings: s } as never).eq('id', orgId)
/** The page's brand primary, resolved to a color. */
const primary = (page: Page) => page.evaluate(() => {
  const d = document.createElement('div')
  d.style.background = 'var(--ui-primary)'
  document.body.append(d)
  const c = getComputedStyle(d).backgroundColor
  d.remove()
  return c
})
const TEAL = /0\.511 0\.096 186\.391/ // Tailwind teal-700, the swatch's light-mode shade

async function pngOf(page: Page, w: number, h: number) {
  return Buffer.from(await page.evaluate(async ([w, h]) => {
    const c = document.createElement('canvas')
    c.width = w!
    c.height = h!
    const x = c.getContext('2d')!
    x.fillStyle = '#c2410c'
    x.fillRect(0, 0, w!, h!)
    const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'))
    return Array.from(new Uint8Array(await blob.arrayBuffer()))
  }, [w, h]))
}

test('a company logo and color show on the customer’s quote link', async ({ page, browser, team }, info) => {
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const before = await settings(team.orgId)
  try {
    await page.goto('/settings')
    await page.getByLabel('Upload logo').setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: await pngOf(page, 900, 300) })
    await expect(page.getByTestId('logo-preview')).toBeVisible({ timeout: 15_000 })
    await page.getByRole('group', { name: 'Brand color' }).locator('[data-brand="teal"]').click()
    await expect.poll(async () => String((await settings(team.orgId)).logo ?? ''), { timeout: 15_000 }).toContain(`/logos/${team.orgId}/logo-`)
    await expect.poll(async () => (await settings(team.orgId)).brand, { timeout: 15_000 }).toBe('teal')
    const url = String((await settings(team.orgId)).logo)
    // Shrunk on the device to at most 512px.
    expect(await page.evaluate(async (u) => { const i = new Image(); i.src = u; await i.decode(); return [i.naturalWidth, i.naturalHeight] }, url)).toEqual([512, 171])

    await newQuote(page)
    await page.getByPlaceholder('Jane Smith').fill('Logo Check')
    const link = await sendLink(page)
    const phone = await customerPhone(browser, use)
    await phone.goto(link)
    await expect(phone.getByTestId('doc-logo')).toHaveAttribute('src', url)
    await expect.poll(() => primary(phone)).toMatch(TEAL)

    // Removing the logo takes it off links already sent; initials show instead.
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Remove' }).click()
    await expect.poll(async () => (await settings(team.orgId)).logo ?? null, { timeout: 15_000 }).toBeNull()
    await phone.reload()
    await expect(phone.locator('.logo-tile.mono')).toBeVisible()
    await expect(phone.getByTestId('doc-logo')).toHaveCount(0)
  } finally {
    await setSettings(team.orgId, before)
  }
})

test('customer pages only show a logo from the company’s own folder', async ({ page, browser, team }, info) => {
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const before = await settings(team.orgId)
  try {
    await newQuote(page)
    await page.getByPlaceholder('Jane Smith').fill('Foreign Logo')
    const link = await sendLink(page)
    // Another company's folder, and an outside address: neither is shown.
    for (const logo of [
      `${process.env.SUPABASE_URL}/storage/v1/object/public/logos/00000000-0000-0000-0000-000000000000/logo-x.png`,
      'https://example.com/tracker.png',
    ]) {
      await setSettings(team.orgId, { ...before, logo })
      const token = link.split('/s/')[1]
      const r = await (await page.request.get(`/api/public/q/${token}?preview=1`)).json()
      expect(r.quote.b.logo).toBe('')
    }
    const phone = await customerPhone(browser, use)
    await phone.goto(link)
    await expect(phone.locator('.logo-tile.mono')).toBeVisible()
  } finally {
    await setSettings(team.orgId, before)
  }
})

test('a tech can’t upload or remove the company logo', async ({ team }, info) => {
  const tech = await createUser(team, 'tech', `tech-logo-${info.workerIndex}-${Date.now().toString(36)}`)
  const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email: tech.email })
  const { createClient } = await import('@supabase/supabase-js')
  const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
  expect((await client.auth.verifyOtp({ token_hash: link.properties.hashed_token, type: 'magiclink' })).error).toBeNull()
  const png = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], { type: 'image/png' })
  const up = await client.storage.from('logos').upload(`${team.orgId}/logo-tech.png`, png, { contentType: 'image/png' })
  expect(up.error).not.toBeNull()
  // An owner's file stays put when a tech tries to delete it.
  const path = `${team.orgId}/logo-owner-${Date.now()}.png`
  expect((await admin.storage.from('logos').upload(path, png, { contentType: 'image/png' })).error).toBeNull()
  await client.storage.from('logos').remove([path])
  expect((await admin.storage.from('logos').list(team.orgId)).data?.some((f) => path.endsWith(f.name))).toBe(true)
  await admin.storage.from('logos').remove([path])
})
