// New customer stays a draft until Save. Leaving after an address pick must
// not create a "No name" customer (#594).
import { test, expect, admin } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

async function customerCount(orgId: string) {
  const { data } = await admin.from('customers').select('id, data, deleted').eq('org_id', orgId).eq('deleted', false)
  return (data ?? []).length
}

test('leaving a new customer without Save does not create a record, and Cancel is available', async ({ page, team }) => {
  await page.goto('/customers')
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  const before = await customerCount(team.orgId)
  const listed = await page.locator('.cline').count()

  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await expect(page).toHaveURL(/\/customers\/.+/)
  await expect(page.getByRole('button', { name: 'Cancel' }).first()).toBeVisible()
  await page.getByPlaceholder('123 Main St, Garland').fill('123 Main St, Garland, TX 75040, USA')
  await page.getByRole('link', { name: '‹ Customers' }).click()
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  await expect(page.getByText('No name')).toHaveCount(0)
  expect(await page.locator('.cline').count()).toBe(listed)
  await expect.poll(() => customerCount(team.orgId)).toBe(before)
})

test('Cancel discards a new customer draft, and Save keeps a named customer', async ({ page, team }) => {
  const name = `Draft Save ${rand()}`
  await page.goto('/customers')
  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill('Should Not Save')
  await page.getByRole('button', { name: 'Cancel' }).first().click()
  await expect(page.getByRole('heading', { name: 'Customers', exact: true })).toBeVisible()
  await expect(page.getByText('Should Not Save')).toHaveCount(0)

  await page.getByRole('button', { name: 'Customer', exact: true }).click()
  await page.getByPlaceholder('Jane Smith').fill(name)
  await page.getByPlaceholder('123 Main St, Garland').fill('500 Offline Save Rd, Garland, TX')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  await expect.poll(async () => {
    const { data } = await admin.from('customers').select('data').eq('org_id', team.orgId).eq('deleted', false)
    return (data ?? []).some((row) => row.data?.name === name)
  }).toBe(true)

  await page.goto('/customers')
  const saved = page.locator('.cline').filter({ hasText: name })
  await expect(saved).toBeVisible()
  await saved.click()
  await page.getByPlaceholder('Jane Smith').fill(`${name} Edited`)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect.poll(async () => {
    const { data } = await admin.from('customers').select('data').eq('org_id', team.orgId).eq('deleted', false)
    return (data ?? []).some((row) => row.data?.name === `${name} Edited`)
  }).toBe(true)
})
