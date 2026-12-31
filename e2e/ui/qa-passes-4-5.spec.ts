// Regression coverage for Full-App QA Hardening Passes 4 and 5.
// The office UI opens from a cached membership. Supabase is stubbed.
import { test, expect, type Page } from '@playwright/test'

const membership = {
  userId: 'ui-user',
  email: 'owner@example.com',
  orgId: 'ui-org',
  orgName: 'UI Company',
  role: 'owner' as const,
  displayName: 'Owner',
}

const now = '2026-12-01T12:00:00.000Z'

async function seedOffice(page: Page, extra: Record<string, unknown> = {}, offline = true) {
  await page.addInitScript(({ m, extraRows, offline: off }) => {
    localStorage.setItem('qm.membership', JSON.stringify(m))
    localStorage.setItem(`qm.${m.orgId}.${m.userId}.settings`, JSON.stringify({
      businessName: 'UI Company', validDays: 30, closedDays: [0], nextNumber: 1101, nextInvoiceNumber: 1001,
      terms: 'Installation and cleanup included.',
      ...(extraRows.settings as object ?? {}),
    }))
    for (const [key, value] of Object.entries(extraRows)) {
      if (key === 'settings') continue
      localStorage.setItem(`qm.${m.orgId}.${m.userId}.${key}`, JSON.stringify(value))
    }
    if (off) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    const sw = navigator.serviceWorker
    if (sw) sw.register = () => Promise.resolve(undefined as unknown as ServiceWorkerRegistration)
  }, { m: membership, extraRows: extra, offline })
  await page.route(/supabase\.co|stripe\.com/, (route) => route.abort())
}

/** Going online refreshes the membership. Without a saved session the harness is sent to sign-in. */
async function keepSignedInWhenOnline(page: Page) {
  await page.goto('/login')
  const supabaseUrl = await page.evaluate(() => {
    const nuxt = (window as unknown as { __NUXT__?: { config?: { public?: { supabase?: { url?: string } } } } }).__NUXT__
    return nuxt?.config?.public?.supabase?.url || ''
  })
  const ref = new URL(supabaseUrl).hostname.split('.')[0]
  const session = {
    access_token: 'ui-access',
    refresh_token: 'ui-refresh',
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    expires_in: 3600,
    token_type: 'bearer',
    user: { id: membership.userId, email: membership.email, aud: 'authenticated', role: 'authenticated' },
  }
  await page.context().addCookies([{
    name: `sb-${ref}-auth-token`,
    value: encodeURIComponent(JSON.stringify(session)),
    url: page.url(),
  }])
}

function memberRow() {
  return [{
    org_id: membership.orgId,
    role: membership.role,
    email: membership.email,
    display_name: membership.displayName,
    active: true,
    organizations: { name: membership.orgName, settings: {} },
  }]
}

test('Use here takes over a paused tab and resumes the app', async ({ page, context }) => {
  await seedOffice(page)
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /Today|My Day/ })).toBeVisible()

  const other = await context.newPage()
  await seedOffice(other)
  await other.goto('/')
  await expect(other.getByRole('alertdialog')).toBeVisible()
  await expect(other.getByRole('button', { name: 'Use here' })).toBeVisible()
  await other.getByRole('button', { name: 'Use here' }).click()
  await expect(other.getByRole('alertdialog')).toHaveCount(0, { timeout: 10_000 })
  await expect(other.getByRole('heading', { name: /Today|My Day/ })).toBeVisible()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  await other.close()
})

test('customer delete promises Recently deleted restore, and /deleted can restore a customer', async ({ page }) => {
  await seedOffice(page, {
    customers: [{ id: 'c-del', name: 'QA Delete Me', phone: '', email: '', address: '', notes: '', createdAt: now }],
  })
  await keepSignedInWhenOnline(page)
  await page.goto('/customers/c-del')
  await expect(page.getByRole('heading', { name: 'QA Delete Me' })).toBeVisible()
  await page.getByRole('button', { name: 'Delete customer' }).click()
  await expect(page.getByRole('alertdialog')).toContainText('You can restore this customer from Recently deleted within 30 days.')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete customer' }).click()
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  await expect(page.getByText('QA Delete Me')).toHaveCount(0)

  await page.unroute(/supabase\.co|stripe\.com/)
  await page.route(/supabase\.co/, async (route) => {
    const url = route.request().url()
    if (url.includes('/customers') && route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ id: 'c-del', data: { id: 'c-del', name: 'QA Delete Me' }, updated_at: now }]),
      })
    }
    if (url.includes('/quotes') && route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    }
    if (url.includes('/members') && route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(memberRow()) })
    }
    if (route.request().method() === 'PATCH' || route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    }
    return route.abort()
  })
  await page.goto('/deleted')
  await expect(page.getByText('QA Delete Me')).toBeVisible()
  await expect(page.getByText('Customer ·')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Restore' })).toBeDisabled()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    dispatchEvent(new Event('online'))
  })
  await expect(page.getByRole('button', { name: 'Restore' })).toBeEnabled()
  await page.getByRole('button', { name: 'Restore' }).click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: 'QA Delete Me restored' })).toBeVisible()
})

test('Recently deleted disables Restore while the harness reports offline', async ({ page }) => {
  await seedOffice(page, {
    customers: [{ id: 'c-del', name: 'QA Offline Restore', phone: '', email: '', address: '', notes: '', createdAt: now }],
  })
  await keepSignedInWhenOnline(page)
  await page.unroute(/supabase\.co|stripe\.com/)
  await page.route(/supabase\.co/, async (route) => {
    const url = route.request().url()
    if (url.includes('/customers') && route.request().method() === 'GET') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ id: 'c-del', data: { id: 'c-del', name: 'QA Offline Restore' }, updated_at: now }]),
      })
    }
    if (url.includes('/members') && route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(memberRow()) })
    }
    if (route.request().method() === 'PATCH' || route.request().method() === 'GET') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
    }
    return route.abort()
  })
  await page.goto('/deleted')
  await expect(page.getByText("You're offline. Reconnect, then restore again.")).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true })
    dispatchEvent(new Event('online'))
  })
  const row = page.locator('.list-row').filter({ hasText: 'QA Offline Restore' })
  await expect(row).toBeVisible()
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    dispatchEvent(new Event('offline'))
  })
  await expect(page.getByText("You're offline. Reconnect, then restore again.")).toBeVisible()
  await expect(row.getByRole('button', { name: 'Restore' })).toBeDisabled()
  await expect(row.getByRole('button', { name: 'Restoring…' })).toHaveCount(0)
})

test('reports distinguish sent-this-month counts from approved-this-month sold counts, and use singular point', async ({ page }) => {
  await seedOffice(page)
  await page.route('**/api/reports/summary**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      month: '2026-12',
      timeZone: 'UTC',
      sent: 15,
      approved: 6,
      declined: 1,
      expired: 0,
      open: 8,
      closeRate: 0.4,
      soldCount: 10,
      totalSold: 9461.99,
      averageTicket: 946.2,
      optionMix: {
        good: { count: 1, share: 0.1 },
        better: { count: 8, share: 0.8 },
        best: { count: 1, share: 0.1 },
        other: { count: 0, share: 0 },
        targets: { good: 0.15, better: 0.74, best: 0.11 },
      },
      empty: false,
      techs: [
        {
          techId: 'tech-a', name: 'Alex Rivera', sent: 8, approved: 4, closeRate: 0.5,
          revenue: 6200, soldCount: 6, averageTicket: 1033.33, jobsDone: 7,
          avgTimeMs: 45 * 60_000, avgTimeLabel: '45m',
        },
        {
          techId: '', name: 'Unassigned', sent: 2, approved: 0, closeRate: 0,
          revenue: 0, soldCount: 0, averageTicket: null, jobsDone: 1,
          avgTimeMs: null, avgTimeLabel: '—',
        },
      ],
    }),
  }))
  await page.goto('/reports')
  await expect(page.getByTestId('close-rate')).toHaveText('40%')
  await expect(page.getByText('Sent this month', { exact: true })).toBeVisible()
  await expect(page.getByText('Approved of those sent', { exact: true })).toBeVisible()
  await expect(page.getByTestId('close-approved')).toHaveText('6')
  await expect(page.getByText('10 approved this month')).toBeVisible()
  await expect(page.getByText('5 points under target')).toBeVisible()
  await expect(page.getByText('6 points over target')).toBeVisible()
  await expect(page.getByText('1 point under target')).toBeVisible()
  await expect(page.getByText('1 points under target')).toHaveCount(0)
  await expect(page.getByTestId('tech-scoreboard')).toBeVisible()
  const board = page.getByTestId('tech-scoreboard')
  await expect(board.getByText('Alex Rivera').filter({ visible: true })).toBeVisible()
  await expect(board.getByText('Unassigned').filter({ visible: true })).toBeVisible()
  await expect(board.getByText('45m').filter({ visible: true })).toBeVisible()
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    const sideways = await page.evaluate(() => {
      const scrolling = document.scrollingElement ?? document.documentElement
      return scrolling.scrollWidth - window.innerWidth
    })
    expect(sideways, `reports at ${width}px`).toBeLessThanOrEqual(1)
  }
})

test('sending a $0 quote asks first, and a price over $1,000,000 is rejected', async ({ page }) => {
  await seedOffice(page, {
    quotes: [{
      id: 'q-zero', number: 1200, status: 'draft', createdAt: now, updatedAt: now,
      customer: { name: 'Zero Buyer', phone: '', email: '', address: '' },
      title: 'Free check', note: '', showItems: true, addOns: [],
      options: [{ id: 'o1', tier: 'Good', name: 'Check', features: [], items: [{ id: 'i1', name: 'Visit', qty: 1, price: 0 }] }],
    }],
  })
  await page.goto('/q/q-zero')
  await expect(page.getByRole('heading', { name: 'Quote #1200' })).toBeVisible()
  await expect(page.locator('label.field', { hasText: 'Quote title' }).locator('input')).toHaveValue('Free check')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByTestId('zero-send-warning')).toBeVisible()
  await page.getByRole('button', { name: 'Keep editing' }).click()
  await expect(page.getByTestId('zero-send-warning')).toHaveCount(0)

  await page.getByRole('button', { name: /Check/ }).click()
  await page.getByRole('textbox', { name: 'Price $' }).fill('999999999')
  await expect(page.getByText("Price can't be more than $1,000,000.")).toBeVisible()
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(page.getByRole('alert').filter({ hasText: "A price in Check can't be more than $1,000,000." })).toBeVisible()
  await expect(page.getByTestId('zero-send-warning')).toHaveCount(0)
})

test('$0 invoices are labelled Paid, not Unpaid', async ({ page }) => {
  await seedOffice(page, {
    invoices: [{
      id: 'inv-zero', number: 1090, createdAt: now, updatedAt: now, status: 'unpaid',
      jobId: 'j-zero', customer: { name: 'Zero Bill', phone: '', email: '', address: '' },
      serviceAddress: '', description: '', items: [{ id: 'i1', name: 'Warranty visit', qty: 1, price: 0 }],
      total: 0, payments: [],
    }],
  })
  await page.goto('/invoices')
  await expect(page.getByText('INV-1090')).toBeVisible()
  await expect(page.locator('.list-row').getByText('Paid')).toBeVisible()
  await expect(page.locator('.list-row').getByText('Unpaid')).toHaveCount(0)
})

test('job booked confirmation auto-sends when the toggle is on, and the toast action reports the result', async ({ page }) => {
  await seedOffice(page, {
    settings: { notifyJobBooked: true },
    jobs: [{
      id: 'j-book', createdAt: now, updatedAt: now, status: 'scheduled',
      customer: { name: 'Jordan Example', phone: '', email: 'jordan@example.com', address: '' },
      serviceAddress: '1 Oak St', description: 'Spring replacement',
      items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400 }],
      scheduledDate: '', arrivalWindow: '', assigneeId: '', assigneeName: '',
    }],
  })
  await page.route('**/api/jobs/confirm', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ status: 'redirected', to: 'jordan@example.com' }),
  }))
  await page.goto('/jobs/j-book')
  await page.getByRole('button', { name: 'Schedule job', exact: true }).click()
  const sheet = page.getByTestId('schedule-sheet')
  const day = new Date()
  day.setDate(day.getDate() + 1)
  while (day.getDay() === 0) day.setDate(day.getDate() + 1)
  const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  await sheet.locator('#sched-date').fill(key)
  await page.getByTestId('sched-save').click()
  await expect(page.locator('[data-slot="title"]').filter({ hasText: /Confirmation redirected|confirmation will send/ })).toBeVisible()
})

test('Complete and invoice kicks the job-finished email instead of leaving no send recorded', async ({ page }) => {
  await seedOffice(page, {
    settings: { notifyJobFinished: true },
    jobs: [{
      id: 'j-fin', createdAt: now, updatedAt: now, status: 'in_progress',
      customer: { name: 'Finish Buyer', phone: '', email: 'finish@example.com', address: '' },
      serviceAddress: '1 Oak St', description: 'Replace springs',
      items: [{ id: 'i1', name: 'Springs', qty: 1, price: 400 }],
      scheduledDate: '2026-12-20', arrivalWindow: '8-10 AM', assigneeId: '', assigneeName: '',
    }],
  })
  let delivered = 0
  await page.route('**/api/jobs/job-finished', (route) => {
    delivered++
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sent: 0, redirected: 1, skipped: 0, held: 0, failed: 0 }) })
  })
  await page.route('**/api/jobs/finished-history', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{ status: 'redirected', outcome: 'qa-redirected', created_at: now, claimed_at: now, sent_at: now }]),
  }))
  await page.goto('/jobs/j-fin')
  await page.getByRole('button', { name: 'Complete & invoice' }).click()
  await expect(page.getByRole('heading', { name: /Invoice|INV-/ })).toBeVisible()
  await page.goto('/jobs/j-fin')
  await expect(page.getByText('Job finished email')).toBeVisible()
  await expect(page.getByText('No send recorded yet')).toHaveCount(0)
})

test('address field explains when suggestions are unavailable and still accepts typing', async ({ page }) => {
  await seedOffice(page, {
    customers: [{ id: 'c-addr', name: 'Address Hint', phone: '', email: '', address: '', notes: '', createdAt: now }],
  })
  await page.route('**/api/address/suggestions*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ available: true, suggestions: [], unavailable: true }),
  }))
  await page.goto('/customers/c-addr')
  await expect(page.getByRole('heading', { name: 'Address Hint' })).toBeVisible()
  const field = page.getByPlaceholder('123 Main St, Garland')
  await field.fill('123 Main')
  await expect(page.getByTestId('address-suggestions-unavailable')).toHaveText('Address suggestions are unavailable right now. Type the full address.')
  await field.fill('123 Main St, Garland, TX 75040')
  await expect(field).toHaveValue('123 Main St, Garland, TX 75040')
  await expect(page.getByRole('option')).toHaveCount(0)
})

test('More lists Notification settings and Sign out as real controls', async ({ page }) => {
  await seedOffice(page)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/more')
  const notes = page.getByTestId('more-notifications')
  const out = page.getByTestId('more-sign-out')
  await expect(notes).toBeVisible()
  await expect(out).toBeVisible()
  expect((await notes.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  expect((await out.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await notes.click()
  await expect(page).toHaveURL(/\/settings/)
  await expect(page.getByRole('heading', { name: 'Customer emails' })).toBeVisible()
})
