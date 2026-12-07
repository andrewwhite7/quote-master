// One happy path: Email on a quote sends from the server, with the customer's link.
// The test server writes the message to e2e/.outbox. Nothing is really sent.
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { test, expect, admin, newQuote, dbQuote } from './fixtures'

interface Mail { to: string[], subject: string, text: string, html: string }
const OUTBOX = 'e2e/.outbox'
const mailTo = (addr: string): Mail[] => existsSync(OUTBOX)
  ? readdirSync(OUTBOX).map((f) => JSON.parse(readFileSync(`${OUTBOX}/${f}`, 'utf8')) as Mail).filter((m) => m.to.includes(addr.toLowerCase()) || m.to.includes(addr))
  : []
const rand = () => Math.random().toString(36).slice(2, 8)

test('Email sends the quote from the server with a button to the customer’s link', async ({ page, team }) => {
  const cust = `cust-${rand()}@example.com`
  const id = await newQuote(page)
  await page.getByPlaceholder('Jane Smith').fill('Email Person')
  await page.getByPlaceholder('jane@email.com').fill(cust)
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Link ready')).toBeVisible({ timeout: 15_000 })
  await page.locator('.sheet').getByRole('button', { name: /Email/ }).click()
  await expect(page.getByText(`Emailed to ${cust}`)).toBeVisible({ timeout: 15_000 })

  const [mail, ...more] = mailTo(cust)
  expect(more).toHaveLength(0)
  expect(mail!.subject).toMatch(/Your quote from/)
  expect(mail!.text).toMatch(/Hi Email Person,/)
  const url = mail!.text.match(/https?:\/\/\S+\/s\/[A-Za-z0-9_-]+/)?.[0]
  expect(url).toBeTruthy()
  expect(mail!.html).toContain(url!)
  expect(mail!.html).not.toMatch(/cost/i)
  await expect.poll(async () => (await dbQuote(team.orgId, id))?.status).toBe('sent')
  const { data: ev } = await admin.from('quote_events').select('type').eq('quote_id', id).eq('type', 'emailed')
  expect(ev).toHaveLength(1)
})
