// A tech sees the crew as names, not an editable picker. Mocked device data.
import { test, expect, type Page } from '@playwright/test'
import { storedText } from '../localData'

const membership = { userId: 'tech-1', email: 'tech@example.com', orgId: 'ui-org', orgName: 'UI Company', role: 'tech' as const, displayName: 'Tess Tech' }
const jobsKey = `qm.${membership.orgId}.${membership.userId}.jobs`
const now = '2026-12-01T12:00:00.000Z'
const job = {
  id: 'j-crew', createdAt: now, updatedAt: now, status: 'scheduled',
  customer: { name: 'Jordan Example', phone: '', email: '', address: '' }, serviceAddress: '1 Oak St',
  description: 'Two-tech install', items: [{ id: 'i1', name: 'Door', qty: 1, price: 0 }],
  scheduledDate: '2026-12-30', arrivalWindow: '8–10 AM',
  assigneeId: 'tech-1', assigneeName: 'Tess Tech',
  assigneeIds: ['tech-1', 'tech-2'], assigneeNames: ['Tess Tech', 'Blair Tech'],
}

async function seed(page: Page) {
  await page.addInitScript(({ m, j }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.jobs`, JSON.stringify([j]))
    localStorage.setItem(`qm.${m.orgId}.team`, JSON.stringify([
      { userId: 'tech-1', name: 'Tess Tech', email: 'tech@example.com', role: 'tech' },
      { userId: 'tech-2', name: 'Blair Tech', email: 'blair@example.com', role: 'tech' },
      { userId: 'owner-1', name: 'Owner', email: 'owner@example.com', role: 'owner' },
    ]))
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, j: job })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

test('a tech sees the full crew as names and cannot change it', async ({ page }) => {
  await seed(page)
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto('/jobs/j-crew')
  await expect(page.getByText(/Assigned to\s*Tess Tech, Blair Tech/)).toBeVisible()

  await page.getByTestId('when-card').click()
  const sheet = page.getByTestId('schedule-sheet')
  await expect(sheet.getByTestId('assignee-readonly')).toHaveText('Tess Tech, Blair Tech')
  await expect(sheet.getByTestId('assignee-picker')).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Cancel' }).click()

  await page.getByRole('link', { name: 'Edit' }).click()
  await expect(page.getByTestId('assignee-readonly')).toHaveText('Tess Tech, Blair Tech')
  await expect(page.getByTestId('assignee-picker')).toHaveCount(0)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page).toHaveURL(/\/jobs\/j-crew/)
  const stored = JSON.parse(await storedText(page, jobsKey) || '[]') as Array<{ assigneeIds?: string[] }>
  expect(stored[0]?.assigneeIds).toEqual(['tech-1', 'tech-2'])
})
