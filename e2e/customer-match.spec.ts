// A second job for the same saved customer reuses that customer instead of
// creating a duplicate. Throwaway company on the dev project only.
import { test, expect, admin } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

async function createJob(page: import('@playwright/test').Page, name: string, phone: string, email: string) {
  await page.goto('/jobs/new')
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('469-555-0100').fill(phone)
  await page.getByPlaceholder('jane@email.com').fill(email)
  await page.getByPlaceholder(/Broken spring/).fill('Spring check')
  await page.getByRole('button', { name: '+ Add item' }).click()
  await page.getByRole('button', { name: /Custom item/ }).click()
  await page.getByRole('textbox', { name: 'Item name' }).last().fill('Service call')
  await page.getByRole('spinbutton', { name: 'Price' }).last().fill('80')
  await page.getByRole('button', { name: 'Create job' }).click()
  await expect(page).toHaveURL(/\/jobs\/(?!new)[^/?]+$/)
}

test('a job reuses an existing saved customer with the same name and phone', async ({ page, team }) => {
  const name = `Pat Reuse ${rand()}`
  const phone = '469-555-0144'
  const email = `pat-reuse-${rand()}@example.com`
  await createJob(page, name, phone, email)
  await expect.poll(async () => {
    const rows = (await admin.from('customers').select('id, data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    return rows.filter((r) => r.data.name === name).length
  }).toBe(1)

  await createJob(page, name, phone, '')
  await expect.poll(async () => {
    const rows = (await admin.from('customers').select('id, data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    return rows.filter((r) => r.data.name === name).length
  }).toBe(1)

  const customers = (await admin.from('customers').select('id, data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
  const saved = customers.find((r) => r.data.name === name)!
  expect(saved.data.email).toBe(email)
  let linked: Array<{ data: { customer?: { name?: string, email?: string }, customerId?: string } }> = []
  await expect.poll(async () => {
    const jobs = (await admin.from('jobs').select('data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    linked = jobs.filter((j) => j.data.customer?.name === name)
    return linked.length
  }).toBe(2)
  expect(new Set(linked.map((j) => j.data.customerId))).toEqual(new Set([saved.id]))
  expect(linked.every((j) => j.data.customer?.email === email)).toBe(true)
})

test('a first name reuses the full-name customer when phone and email match', async ({ page, team }) => {
  const full = `QA566 Pat Matchson ${rand()}`
  const first = full.replace(/ Matchson.*/, '')
  const phone = '555-0101-566'
  const email = `qa566-pat-${rand()}@example.com`
  await createJob(page, full, phone, email)
  await expect.poll(async () => {
    const rows = (await admin.from('customers').select('id, data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    return rows.filter((r) => r.data.name === full).length
  }).toBe(1)

  await createJob(page, first, phone, email.toUpperCase())
  await expect.poll(async () => {
    const rows = (await admin.from('customers').select('id, data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    return rows.filter((r) => r.data.phone === phone || String(r.data.email || '').toLowerCase() === email).map((r) => r.data.name)
  }).toEqual([full])
})

test('a shared phone with a clearly different name does not reuse the other customer', async ({ page, team }) => {
  const phone = '469-555-0188'
  const first = `Open Match ${rand()}`
  const second = `Other Match ${rand()}`
  await createJob(page, first, phone, `open-${rand()}@example.com`)
  await createJob(page, second, phone, `other-${rand()}@example.com`)
  await expect.poll(async () => {
    const rows = (await admin.from('customers').select('data').eq('org_id', team.orgId).eq('deleted', false)).data ?? []
    return rows.filter((r) => r.data.name === first || r.data.name === second).map((r) => r.data.name).sort()
  }).toEqual([first, second].sort())
})
