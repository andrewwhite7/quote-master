// The flows QA still clicks by hand, at a phone width (375) and a desktop
// width (1280). Chromium only: these tests are not tagged @iphone or @ipad,
// so the WebKit device projects do not run them a second time.
//
// Each signed-in test uses the suite's throwaway company on the dev project
// (never the shared QA Sandbox, never production). Sign-in uses /qa-login,
// the same passphrase path QA uses. Invoice payment and offline sync talk to
// the dev database for real: nothing here stubs those requests.
import { test as base, type Page } from '@playwright/test'
import { test, expect, admin, newQuote, dbQuote, confirmClosedDay, holds } from './fixtures'
import { idbReplace, idbRows, plantRows } from './localData'

const QA_SECRET = 'e2e-only-qa-passphrase-not-a-real-one'
const VIEWPORTS = [
  { width: 375, height: 812, shell: 'tabs' as const },
  { width: 1280, height: 800, shell: 'sidebar' as const },
]
const IDLE_MS = 4_000
const rand = () => Math.random().toString(36).slice(2, 8)
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const moneyOf = (s: string) => Number(s.replace(/[^\d.-]/g, ''))

type Shell = 'tabs' | 'sidebar'

async function expectShell(page: Page, shell: Shell) {
  const tabs = page.getByRole('navigation', { name: 'Tabs' })
  const side = page.getByRole('complementary', { name: 'Main menu' })
  if (shell === 'tabs') {
    await expect(tabs).toBeVisible()
    await expect(side).toBeHidden()
  } else {
    await expect(side).toBeVisible()
    await expect(tabs).toBeHidden()
  }
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1)
}

function trackWrites(page: Page) {
  const writes: string[] = []
  page.on('request', (req) => {
    const method = req.method()
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return
    const url = req.url()
    if (!url.includes('/rest/v1/')) return
    writes.push(`${method} ${url.split('?')[0]}`)
  })
  return writes
}

/** Quote, job, and invoice uploads. Company bookkeeping (the next number) is not a push of the edit. */
function dataWrites(writes: string[]) {
  return writes.filter((line) => /\/rest\/v1\/(quotes|jobs|invoices)(?:\/|$)/.test(line))
}

/** Paid this month in the dev database, same sum the Today tile shows once it has caught up. */
async function dbPaidThisMonth(orgId: string) {
  const { data } = await admin.from('invoices').select('data').eq('org_id', orgId).eq('deleted', false)
  const now = new Date()
  const total = (data ?? []).reduce((sum, row) => {
    const payments = row.data.payments?.length ? row.data.payments : row.data.payment ? [row.data.payment] : []
    return sum + payments.reduce((inner: number, payment: { amount: number, at: string }) => {
      const date = new Date(payment.at)
      return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() ? inner + payment.amount : inner
    }, 0)
  }, 0)
  return Math.round(total * 100) / 100
}

/** Wait until no new dev-database write has started for `quietMs`. */
async function waitQuiet(writes: string[], quietMs = 1_500) {
  let last = -1
  let since = Date.now()
  await expect.poll(() => {
    if (writes.length !== last) { last = writes.length; since = Date.now() }
    return Date.now() - since >= quietMs ? 'quiet' : 'busy'
  }, { timeout: 20_000 }).toBe('quiet')
}

async function createJob(page: Page, opts: {
  name: string
  date: string
  phone?: string
  address?: string
  assignee?: string
  price?: number
}) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(opts.name)
  if (opts.phone) await page.getByPlaceholder('469-555-0100').fill(opts.phone)
  if (opts.address) await page.getByPlaceholder('123 Main St, Garland').fill(opts.address)
  await page.getByPlaceholder(/Broken spring/).fill('Diagnostic visit')
  if (opts.price != null) {
    await page.getByRole('button', { name: '+ Add item' }).click()
    await page.getByRole('button', { name: /Custom item/ }).click()
    await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
    await page.getByRole('spinbutton', { name: 'Price' }).last().fill(String(opts.price))
  }
  const date = page.locator('#job-date')
  await date.fill(opts.date)
  await expect(date).toHaveValue(opts.date)
  if (opts.assignee) {
    const who = page.getByTestId('assignee-picker')
    await expect(who.getByRole('button', { name: opts.assignee })).toBeVisible()
    await who.getByRole('button', { name: opts.assignee }).click()
  }
  await page.getByRole('button', { name: 'Create job' }).click()
  await confirmClosedDay(page)
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
  return page.url().split('/jobs/')[1]!
}

const dbJob = async (orgId: string, id: string) =>
  (await admin.from('jobs').select('*').eq('org_id', orgId).eq('id', id).maybeSingle()).data
const dbInvoice = async (orgId: string, id: string) =>
  (await admin.from('invoices').select('*').eq('org_id', orgId).eq('id', id).maybeSingle()).data

async function openQuotes(page: Page, shell: Shell) {
  const nav = shell === 'tabs'
    ? page.getByRole('navigation', { name: 'Tabs' })
    : page.getByRole('complementary', { name: 'Main menu' })
  await nav.getByRole('link', { name: 'Quotes' }).click()
  await expect(page.getByRole('heading', { name: 'Quotes', exact: true })).toBeVisible()
}

async function openPricebook(page: Page, shell: Shell) {
  if (shell === 'tabs') {
    await page.getByRole('navigation', { name: 'Tabs' }).getByRole('link', { name: 'More' }).click()
    await page.getByRole('link', { name: 'Pricebook' }).click()
  } else {
    await page.getByRole('complementary', { name: 'Main menu' }).getByRole('link', { name: 'Pricebook' }).click()
  }
  await expect(page.getByRole('heading', { name: 'Pricebook', exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Templates/ }).click()
}

type Snap = Record<string, string | null>

// localStorage keys as they are, plus every IndexedDB row (the lists and the
// sync log, #208) under an `idb:` prefix.
async function storageSnapshot(page: Page): Promise<Snap> {
  const out: Snap = await page.evaluate(() => {
    const ls: Record<string, string | null> = {}
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key) ls[key] = localStorage.getItem(key)
    }
    return ls
  })
  for (const [key, value] of Object.entries(await idbRows(page))) out[`idb:${key}`] = value
  return out
}

async function restoreAndReload(page: Page, snap: Snap) {
  const rows: Record<string, string> = {}
  const ls: Snap = {}
  for (const [key, value] of Object.entries(snap)) {
    if (key.startsWith('idb:')) rows[key.slice(4)] = value as string
    else ls[key] = value
  }
  await idbReplace(page, rows)
  snap = ls
  // Wait for the main frame to navigate. A plain 'load' listener can resolve
  // on the page that is already open, and the assertion then runs before the reload.
  const navigated = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame())
  await page.evaluate((saved) => {
    const keep = new Set(Object.keys(saved))
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (key && !keep.has(key)) localStorage.removeItem(key)
    }
    for (const [key, value] of Object.entries(saved)) {
      if (value == null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
    location.reload()
  }, snap).catch((err) => {
    if (!/context was destroyed|navigation/i.test(String(err))) throw err
  })
  await navigated
}

/**
 * Stored owner templates and drafts with the shapes that used to crash startup.
 * Takes the person's current IndexedDB rows and returns them with the bad
 * shapes added. plantRows (an init script) puts them in before the app boots.
 */
function badRows(rows: Record<string, string>, prefix: string, which: string): Record<string, string> {
  const templates = JSON.parse(rows[prefix + 'templates'] || '[]')
  const quotes = JSON.parse(rows[prefix + 'quotes'] || '[]')
  while (templates.length < 3) templates.push({ id: `e2e-tpl-${templates.length}`, name: `Extra template ${templates.length}`, options: [{ id: 'keep', name: 'Keep', items: [] }] })
  const now = new Date().toISOString()
  const draft = (id: string, name: string, options: unknown) => {
    const row: { [key: string]: unknown } = {
      id, number: 1, status: 'draft', title: name, createdAt: now, updatedAt: now,
      customer: { name, phone: '', email: '', address: '' },
    }
    if (options !== 'omit') row.options = options
    return row
  }
  const want = (name: string) => which === 'all' || which === name
  if (want('template-without-options')) delete templates[0]!.options
  if (want('null-option')) templates[1]!.options = [null]
  if (want('option-without-features')) templates[2]!.options = [{ id: 'bare', name: 'Bare option' }]
  if (want('draft-without-options')) quotes.unshift(draft('e2e-no-options', 'Odd Draft', 'omit'))
  if (want('null-option')) quotes.unshift(draft('e2e-null-option', 'Null Option', [null]))
  if (want('option-without-features')) quotes.unshift(draft('e2e-no-features', 'No Features', [{ id: 'o1', name: 'Bare option' }]))
  return { ...rows, [prefix + 'templates']: JSON.stringify(templates), [prefix + 'quotes']: JSON.stringify(quotes) }
}

async function openedOrRecoverable(page: Page) {
  const today = page.getByRole('heading', { name: 'Today', exact: true })
  const failed = page.getByRole('heading', { name: /couldn't be opened/ })
  await expect(today.or(failed)).toBeVisible()
  await expect(page.getByText('Internal Server Error')).toHaveCount(0)
  await expect(page.getByText(/called before sign-in/)).toHaveCount(0)
  return (await failed.isVisible()) ? 'failed' as const : 'today' as const
}

// Sign-in does not need a throwaway company. base (not the fixture test)
// skips that worker setup. Serial so the two widths don't share the one QA account at once.
base.describe('QA sign-in', () => {
  base.describe.configure({ mode: 'serial' })
  for (const vp of VIEWPORTS) {
    base.describe(`${vp.width}px`, () => {
      base.use({ viewport: { width: vp.width, height: vp.height } })
      base('passphrase signs in and Today fits', async ({ page }) => {
        const started = Date.now()
        await page.goto('/qa-login')
        await page.getByLabel('QA passphrase').fill(QA_SECRET)
        await page.getByRole('button', { name: 'Sign in as QA' }).click()
        await expect(page).toHaveURL('/')
        await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()
        expect(Date.now() - started).toBeLessThan(10_000)
        const member = await page.evaluate(() => JSON.parse(localStorage.getItem('qm.membership') || 'null'))
        expect(member.role).toBe('owner')
        const { data: org } = await admin.from('organizations').select('qa_sandbox').eq('id', member.orgId).single()
        expect(org?.qa_sandbox).toBe(true)
        await expectShell(page, vp.shell)
        await noOverflow(page)
      })
    })
  }
})

for (const vp of VIEWPORTS) {
  test.describe(`QA flows at ${vp.width}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } })

    test('creating a job stores the date', async ({ page, team }) => {
      const today = dayKey(new Date())
      const name = `Dated ${rand()}`
      const id = await createJob(page, { name, date: today })
      await expect(page.locator('.when-day')).toHaveText('Today')
      await expect.poll(async () => (await dbJob(team.orgId, id))?.data.scheduledDate, { timeout: 20_000 }).toBe(today)
      await noOverflow(page)
    })

    test('creating a quote and choosing an option', async ({ page, team }) => {
      const id = await newQuote(page)
      const name = `Chooser ${rand()}`
      await page.getByPlaceholder('Jane Smith').fill(name)
      await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name, { timeout: 20_000 }).toBe(name)
      await page.getByRole('link', { name: 'Present' }).click()
      await page.locator('.slide').first().getByRole('button', { name: 'Choose this option' }).click()
      const chosen = page.locator('article.opt.sel')
      await expect(chosen.getByText('Your choice')).toBeVisible()
      const optionName = ((await chosen.getByRole('heading').textContent()) || '').trim()
      expect(optionName.length).toBeGreaterThan(0)
      await expect(page.locator('.bar-label')).toContainText(optionName)
      await expect(page.getByRole('button', { name: /Approve & Sign/ })).toBeEnabled()
      await noOverflow(page)
    })

    test('invoice and record a cash payment', async ({ page, team }) => {
      test.setTimeout(60_000)
      const price = 125
      await page.goto('/')
      // The tile lags the database when another test on this company already recorded a payment.
      await expect.poll(async () => {
        const shown = moneyOf(await page.getByTestId('paid-this-month').innerText())
        return shown === await dbPaidThisMonth(team.orgId)
      }, { timeout: 20_000 }).toBe(true)
      const before = await dbPaidThisMonth(team.orgId)
      const jobId = await createJob(page, { name: `Payer ${rand()}`, date: dayKey(new Date()), price })
      await page.getByRole('button', { name: 'Complete & invoice now' }).click()
      await expect(page).toHaveURL(/\/invoices\//)
      const invoiceId = page.url().split('/invoices/')[1]!.split('?')[0]!
      await expect(page.getByTestId('invoice-status')).toHaveText('Unpaid')
      await page.getByRole('button', { name: 'Record payment' }).click()
      await page.getByRole('radio', { name: 'Cash' }).click()
      await page.getByRole('spinbutton', { name: 'Amount' }).fill(String(price))
      await page.getByRole('button', { name: /^Record \$/ }).click()
      await expect(page.getByTestId('invoice-status')).toHaveText('Paid')
      await expect.poll(async () => (await dbInvoice(team.orgId, invoiceId))?.data.status, { timeout: 20_000 }).toBe('paid')
      expect((await dbInvoice(team.orgId, invoiceId))!.data.payment).toMatchObject({ method: 'cash', amount: price })
      await expect.poll(async () => (await dbJob(team.orgId, jobId))?.data.status, { timeout: 20_000 }).toBe('paid')
      await page.goto('/')
      await expect.poll(async () => {
        const shown = moneyOf(await page.getByTestId('paid-this-month').innerText())
        const db = await dbPaidThisMonth(team.orgId)
        return shown === db && db === before + price
      }, { timeout: 20_000 }).toBe(true)
    })

    test('My Day filters to my jobs and offers Navigate and Call', async ({ page, team }) => {
      test.setTimeout(60_000)
      const ownerName = 'Pat Owner'
      await admin.from('members').update({ display_name: ownerName }).eq('org_id', team.orgId).eq('user_id', team.owner.id)
      const today = dayKey(new Date())
      const mine = `My Stop ${rand()}`
      const other = `Other Crew ${rand()}`
      const address = '123 Test St, Garland, TX 75040'
      const otherId = await createJob(page, { name: other, date: today, address })
      await expect.poll(async () => (await dbJob(team.orgId, otherId))?.data.scheduledDate, { timeout: 20_000 }).toBe(today)
      const mineId = await createJob(page, { name: mine, date: today, address, phone: '214-555-0100', assignee: ownerName })
      await expect.poll(async () => (await dbJob(team.orgId, mineId))?.data.assigneeId, { timeout: 20_000 }).toBe(team.owner.id)
      await page.goto('/')
      await expectShell(page, vp.shell)
      await expect(page.getByRole('button', { name: 'Everyone' })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByTestId('next-up')).toBeVisible()
      const list = page.getByTestId('todays-jobs')
      await expect(page.locator('.today-page')).toContainText(mine, { timeout: 20_000 })
      await expect(page.locator('.today-page')).toContainText(other)
      for (const label of ['Everyone', 'Mine']) {
        const box = await page.getByRole('button', { name: label }).boundingBox()
        expect(box!.height).toBeGreaterThanOrEqual(44)
      }
      await page.getByRole('button', { name: 'Mine' }).click()
      await expect(page.getByTestId('next-up')).toContainText(mine)
      await expect(list.getByText(other)).toHaveCount(0)
      const navigate = page.getByRole('link', { name: 'Navigate' })
      const call = page.getByRole('link', { name: 'Call' })
      await expect(navigate).toHaveAttribute('href', new RegExp(encodeURIComponent(address).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
      await expect(call).toHaveAttribute('href', 'tel:+12145550100')
      for (const link of [navigate, call]) {
        const box = await link.boundingBox()
        expect(box!.height).toBeGreaterThanOrEqual(48)
      }
      await noOverflow(page)
    })

    test('offline edit syncs once when signal returns, and idle does not push', async ({ page, team }) => {
      test.setTimeout(60_000)
      const writes = trackWrites(page)
      const id = await newQuote(page)
      const name = `Offline ${rand()}`
      await page.getByPlaceholder('Jane Smith').fill(name)
      await expect.poll(async () => (await dbQuote(team.orgId, id))?.customer_name, { timeout: 20_000 }).toBe(name)
      await waitQuiet(writes, 4_000)
      writes.length = 0
      await holds(async () => dataWrites(writes).length, 0, IDLE_MS)

      await page.context().setOffline(true)
      await page.evaluate(() => dispatchEvent(new Event('offline')))
      await page.getByPlaceholder(/What I found today/).fill('Typed with no signal')
      await expect(page.getByText(/Offline · \d+ to upload/)).toBeVisible()
      await holds(async () => (await dbQuote(team.orgId, id))?.data.note ?? '', '', 1_500)

      const atReconnect = writes.length
      await page.context().setOffline(false)
      await page.evaluate(() => dispatchEvent(new Event('online')))
      await expect.poll(async () => (await dbQuote(team.orgId, id))?.data.note, { timeout: 20_000 }).toBe('Typed with no signal')
      await waitQuiet(writes)
      const quotePosts = writes.slice(atReconnect).filter((line) => line.startsWith('POST') && line.includes('/rest/v1/quotes'))
      expect(quotePosts).toHaveLength(1)
      writes.length = 0
      await holds(async () => dataWrites(writes).length, 0, IDLE_MS)
    })

    test('incomplete saved data opens or shows the recoverable screen, and never crashes', async ({ page, context }) => {
      test.setTimeout(60_000)
      const crashes: string[] = []
      page.on('pageerror', (err) => crashes.push(err.message))
      // Load the route chunks while online. At 375, Pricebook is behind More and
      // is not prefetched, so an offline visit then dies on the missing script.
      await page.goto('/quotes')
      await expect(page.getByRole('heading', { name: 'Quotes', exact: true })).toBeVisible()
      await page.goto('/pricebook')
      await expect(page.getByRole('heading', { name: 'Pricebook', exact: true })).toBeVisible()
      await page.goto('/more')
      await page.goto('/')
      await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()
      await page.waitForFunction(async () => !!(await navigator.serviceWorker?.ready)?.active, null, { timeout: 15_000 })
      await page.reload()
      await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
      await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()
      const snap = await storageSnapshot(page)
      await context.setOffline(true)
      try {
        // One boot with every bad shape at once: a draft with no options, a
        // template with no options, a null option, and an option with no features.
        // The init script runs before the app reads storage.
        const member = await page.evaluate(() => JSON.parse(localStorage.getItem('qm.membership') || 'null'))
        const prefix = `qm.${member.orgId}.${member.userId}.`
        await page.addInitScript(plantRows, { rows: badRows(await idbRows(page), prefix, 'all'), tag: 'bad-data' })
        await page.reload()
        const mode = await openedOrRecoverable(page)
        if (mode === 'today') {
          await openQuotes(page, vp.shell)
          await expect(page.getByRole('link', { name: /Odd Draft/ })).toBeVisible()
          await expect(page.getByRole('link', { name: /Null Option/ })).toBeVisible()
          await expect(page.getByRole('link', { name: /No Features/ })).toBeVisible()
          await page.getByRole('button', { name: 'New quote' }).first().click()
          await expect(page.getByRole('heading', { name: 'New quote' })).toBeVisible()
          await expect(page.getByText('Spring Replacement')).toBeVisible()
          await page.getByRole('button', { name: 'Cancel' }).click()
          await openPricebook(page, vp.shell)
          await expect(page.getByRole('link', { name: /Spring Replacement/ })).toBeVisible()
          await expect(page.getByRole('link', { name: /Bare option/ })).toBeVisible()
          await noOverflow(page)
        } else {
          await expect(page.getByText('Nothing was deleted')).toBeVisible()
        }
        await restoreAndReload(page, snap)
        // Reload stays on the open page (Pricebook). Today is a client route.
        await page.getByRole('link', { name: 'Today', exact: true }).click()
        await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()

        const beforeFail = await storageSnapshot(page)
        // The previous page writes its good sync log on the way out, so the
        // broken log has to be planted after that, before the app reads it.
        // The log lives in IndexedDB, which an init script cannot write in time,
        // so the broken copy goes in through plantRows (moved in on the way up).
        const rowsNow = await idbRows(page)
        const meta = JSON.parse(rowsNow[`${prefix}sync`] || 'null')
        expect(meta?.synced).toBeTruthy()
        meta.synced.quotes = null
        await page.addInitScript(plantRows, { rows: { ...rowsNow, [`${prefix}sync`]: JSON.stringify(meta) }, tag: 'break-sync' })
        await page.reload()
        await expect(page.getByRole('heading', { name: /couldn't be opened/ })).toBeVisible()
        await expect(page.getByText('Nothing was deleted')).toBeVisible()
        const again = page.getByRole('button', { name: 'Try again' })
        await expect(again).toBeVisible()
        expect((await again.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        await expect(page.getByText(/called before sign-in|Internal Server Error/)).toHaveCount(0)
        const afterFail = await storageSnapshot(page)
        expect(Object.keys(afterFail).sort()).toEqual(Object.keys(beforeFail).sort())
        const changed = Object.keys(beforeFail).filter((key) => beforeFail[key] !== afterFail[key])
        expect(changed.length).toBeGreaterThan(0)
        expect(changed.every((key) => key.endsWith('.sync'))).toBe(true)
        expect(JSON.parse(afterFail[changed[0]!]!).synced.quotes).toBeNull()
        await noOverflow(page)
        await restoreAndReload(page, snap)
        await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()
      } finally {
        await restoreAndReload(page, snap).catch(() => {})
        await context.setOffline(false).catch(() => {})
      }
      await page.reload()
      await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible()
      expect(crashes.filter((message) => /before sign-in|Cannot read properties of/.test(message))).toEqual([])
    })
  })
}
