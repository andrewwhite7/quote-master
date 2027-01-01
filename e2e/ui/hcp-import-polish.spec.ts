// Housecall Pro customer import polish (#616). Preview RPC is mocked so this
// file does not create a company. Places is unused here.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'UI Company',
  role: 'owner' as const,
  displayName: 'Owner',
}

const MATCHED = Array.from({ length: 6 }, (_, i) => ({
  row: i + 2,
  name: `Match ${i + 1}`,
  reason: 'HCP ID',
  key: `id:FAKE-${i + 1}`,
}))

async function seedOffice(page: Page, scheme: 'light' | 'dark' = 'light') {
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, mode }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1001,
    }))
    localStorage.setItem('sf-color-mode', mode)
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, mode: scheme })
  await page.route(/supabase\.co|stripe\.com|maps\.googleapis\.com|places\.googleapis\.com/, async (route) => {
    const url = route.request().url()
    if (url.includes('/rpc/latest_hcp_customer_batch')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: 'null' })
      return
    }
    if (url.includes('/rpc/import_hcp_customers')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          added: 0, matched: 6, skipped: 0, token: 'preview-token', batch: null,
          duplicates: MATCHED, possibleDuplicates: [],
        }),
      })
      return
    }
    await route.abort()
  })
}

async function openImport(page: Page) {
  await page.goto('/settings')
  await expect(page.getByRole('heading', { name: 'Import from Housecall Pro' })).toBeVisible()
  const upload = page.getByLabel('Housecall Pro customers CSV')
  await upload.evaluate(el => el.scrollIntoView({ block: 'center' }))
  return upload
}

const reimportCsv = {
  name: 'reimport-customers.csv',
  mimeType: 'text/csv',
  buffer: Buffer.from(`ID,First Name,Last Name,Mobile Number,Home Number
FAKE-1,Match,One,2025550101,not-a-phone
FAKE-2,Match,Two,2025550102,
FAKE-3,Match,Three,2025550103,
FAKE-4,Match,Four,2025550104,
FAKE-5,Match,Five,2025550105,
FAKE-6,Match,Six,2025550106,
`),
}

test('re-import preview matches the summary, shows the file name, and warns on junk phones', async ({ page }) => {
  await seedOffice(page)
  await page.setViewportSize({ width: 390, height: 844 })
  const upload = await openImport(page)
  await upload.setInputFiles(reimportCsv)
  await expect(page.getByText('Chosen file: reimport-customers.csv')).toBeVisible()
  await expect.poll(async () => upload.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? '')).toBe('reimport-customers.csv')
  await expect(page.getByText('0 new · 6 matched · 0 skipped')).toBeVisible()
  await expect(page.getByText('Matched (not imported again) · 6')).toBeVisible()
  await expect(page.getByText(/Duplicates \(skipped\)/)).toHaveCount(0)
  await expect(page.getByText(/unreadable Home phone "not-a-phone"/)).toBeVisible()
})

test('matched list keeps the last row fully visible at 390, 820, and 1280 in light and dark', async ({ page }) => {
  test.setTimeout(90_000)
  for (const scheme of ['light', 'dark'] as const) {
    await seedOffice(page, scheme)
    for (const size of [{ width: 390, height: 844 }, { width: 820, height: 1180 }, { width: 1280, height: 800 }] as const) {
      await page.setViewportSize(size)
      const upload = await openImport(page)
      await upload.setInputFiles(reimportCsv)
      const heading = page.getByText('Matched (not imported again) · 6')
      await expect(heading).toBeVisible()
      const last = page.getByText('Row 7 · Match 6 · same HCP ID')
      await last.scrollIntoViewIfNeeded()
      await expect(last).toBeVisible()
      const clipped = await last.evaluate((el) => {
        const row = el.getBoundingClientRect()
        const box = el.closest('.import-scroll')?.getBoundingClientRect()
        if (!box) return true
        return row.bottom > box.bottom + 1 || row.top < box.top - 1
      })
      expect(clipped, `${scheme} ${size.width} last matched row`).toBe(false)
    }
  }
})
