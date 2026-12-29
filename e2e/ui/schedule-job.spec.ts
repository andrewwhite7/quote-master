// Mocked UI: the inline schedule sheet on the job page (#95), the Unscheduled
// filter and Jobs tab badge (#108). The app opens offline from a cached
// membership and one unscheduled job on the device; no Supabase company is made.
import { test, expect, type Page } from '@playwright/test'
import { storedText } from '../localData'

const membership = { userId: 'ui-user', email: 'owner@example.com', orgId: 'ui-org', orgName: 'UI Company', role: 'owner' as const, displayName: 'Owner' }
// The jobs list is kept in IndexedDB once the app has moved it there (#208).
const jobsKey = `qm.${membership.orgId}.${membership.userId}.jobs`
const now = '2026-12-01T12:00:00.000Z'
const job = {
  id: 'j-ui', createdAt: now, updatedAt: now, status: 'scheduled', quoteId: 'q-ui',
  customer: { name: 'Jordan Example', phone: '', email: 'jordan@example.com', address: '' }, serviceAddress: '1 Oak St',
  description: 'Spring replacement', items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400, cost: 0 }],
  scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '',
}
const WIDTHS = [320, 375, 768, 1280]
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function nextWeekday(weekday: number) {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  while (d.getDay() !== weekday) d.setDate(d.getDate() + 1)
  return d
}

async function seed(page: Page, scheme: 'light' | 'dark') {
  await page.emulateMedia({ colorScheme: scheme })
  await page.addInitScript(({ m, j }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([j]))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({ businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1002, nextInvoiceNumber: 1001 }))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, j: job })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

for (const scheme of ['light', 'dark'] as const) {
  for (const width of WIDTHS) {
    test(`schedule then reschedule from the job page (${scheme}, ${width}px)`, async ({ page }) => {
      await seed(page, scheme)
      await page.setViewportSize({ width, height: 900 })
      await page.goto('/jobs/j-ui')
      // Unscheduled: Schedule job is the big button, Start job is secondary.
      const schedule = page.getByRole('button', { name: 'Schedule job', exact: true })
      await expect(schedule).toBeVisible()
      await expect(page.getByTestId('start-job')).toBeVisible()
      expect((await schedule.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await schedule.click()
      const sheet = page.getByTestId('schedule-sheet')
      await expect(sheet).toBeVisible()
      await expect.poll(() => sheet.evaluate(el => {
        const bounds = el.getBoundingClientRect()
        return [...el.querySelectorAll("#sched-date, .date-picker-btn, .pills button")].every(control => {
          const rect = control.getBoundingClientRect()
          return rect.left >= 0 && rect.right <= Math.min(innerWidth, bounds.right - parseFloat(getComputedStyle(el).paddingRight))
        })
      })).toBe(true)
      // A Sunday warns, and asks again before saving.
      await sheet.locator('#sched-date').fill(day(nextWeekday(0)))
      await expect(page.getByTestId('sched-closed')).toBeVisible()
      await page.getByTestId('sched-save').click()
      await expect(page.getByRole('button', { name: 'Schedule on Sunday anyway', exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Pick another day', exact: true }).click()
      // Monday, a window, save. The confirmation is offered after the save.
      await sheet.locator('#sched-date').fill(day(nextWeekday(1)))
      await sheet.getByRole('button', { name: '8–10 AM', exact: true }).click()
      await page.getByTestId('sched-save').click()
      await expect(sheet).toHaveCount(0)
      await expect(page.getByTestId('when-card')).toContainText('8:00 AM–10:00 AM')
      await expect(page.getByRole('button', { name: 'Start job', exact: true })).toBeVisible()
      const offer = page.getByRole('button', { name: 'Send confirmation email', exact: true })
      await expect(offer).toBeVisible()
      await offer.click()
      await expect(page.locator('[data-slot="title"]').filter({ hasText: 'Scheduled · confirmation will send when the job has synced' })).toBeVisible()
      await expect.poll(async () => {
        const jobs = JSON.parse(await storedText(page, jobsKey) || '[]') as Array<{ id?: string, confirmRequested?: string }>
        return jobs.some((j) => j.id === 'j-ui' && !!j.confirmRequested)
      }).toBe(true)
      // Reschedule by tapping the When card.
      await page.getByTestId('when-card').click()
      await expect(page.getByRole('heading', { name: 'Reschedule job', exact: true })).toBeVisible()
      await sheet.getByRole('button', { name: '2–4 PM', exact: true }).click()
      await page.getByTestId('sched-save').click()
      await expect(page.getByTestId('when-card')).toContainText('2:00 PM–4:00 PM')
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    })
  }
}

test('Schedule job on the approved Present screen attempts the confirmation email when ticked', async ({ page }) => {
  await seed(page, 'light')
  const quote = {
    id: 'q-ui', number: 1001, status: 'approved', createdAt: now, updatedAt: now,
    customer: job.customer, title: 'Spring replacement', note: '', showItems: false, addOns: [],
    options: [{ id: 'o1', tier: 'Good', name: 'Springs', features: [], items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400, cost: 0 }] }],
    approval: { optionId: 'o1', addOnIds: [], total: 400, signedName: 'Jordan Example', at: now, via: 'device' },
  }
  await page.addInitScript(({ m, q }) => {
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.quotes`, JSON.stringify([q]))
  }, { m: membership, q: quote })
  await page.setViewportSize({ width: 768, height: 900 })
  await page.goto('/q/q-ui/present')
  await page.getByTestId('present-schedule').click()
  const sheet = page.getByTestId('schedule-sheet')
  await sheet.locator('#sched-date').fill(day(nextWeekday(1)))
  await page.getByTestId('sched-confirm').check()
  await page.getByTestId('sched-save').click()
  await expect(sheet).toHaveCount(0)
  // Offline in this mock, so the request is queued on the job and sent after the next sync:
  // proof the box was honoured. The toast also renders a hidden screen-reader announcer,
  // so match the visible title only.
  await expect(page.locator('[data-slot="title"]', { hasText: 'confirmation will send when the job has synced' })).toBeVisible()
  await expect.poll(async () => {
    const jobs = JSON.parse(await storedText(page, jobsKey) || '[]') as Array<{ quoteId?: string, confirmRequested?: string }>
    return jobs.some((j) => j.quoteId === 'q-ui' && !!j.confirmRequested)
  }).toBe(true)
})

test('Jobs shows an Unscheduled (1) pill, a tab badge, and the Today deep link selects it', async ({ page }) => {
  await seed(page, 'light')
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/jobs?filter=unscheduled')
  const pill = page.getByTestId('filter-unscheduled')
  await expect(pill).toHaveText('Unscheduled (1)')
  await expect(pill).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByTestId('jobs-badge')).toHaveText('1')
  expect((await pill.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await expect(page.getByText('Jordan Example')).toBeVisible()
})
