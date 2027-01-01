import { isolatedTest as test, expect } from './fixtures'

test('owner previews, imports and re-imports a Housecall Pro CSV', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  const fixture = {
    name: 'fake-customers.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`ID,First Name,Last Name,Phone,Email,Legacy field
abc,Test,Aspen,2025550101,,x
abc,Test,Repeat,,,
def,Test,Birch,,birch@example.invalid,
,,,,,empty`),
  }
  for (const counts of ['2 new · 1 matched · 1 skipped', '0 new · 3 matched · 1 skipped']) {
    const matched = counts.startsWith('0 new') ? 3 : 1
    await page.goto('/settings')
    const upload = page.getByLabel('Housecall Pro customers CSV')
    await upload.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await upload.setInputFiles(fixture)
    await expect(page.getByText(counts)).toBeVisible()
    await expect(page.getByText(/repeats HCP ID abc/)).toBeVisible()
    await expect(page.getByText(/Unrecognized columns.*Legacy field/)).toBeVisible()
    await expect(page.getByText(`Matched (not imported again) · ${matched}`)).toBeVisible()
    await expect(page.getByText('Chosen file: fake-customers.csv')).toBeVisible()
    await expect.poll(async () => upload.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? '')).toBe('fake-customers.csv')
    const confirm = page.getByRole('button', { name: 'Confirm import' })
    const tabs = page.getByRole('navigation', { name: 'Tabs' })
    await expect(confirm).toBeInViewport({ ratio: 1 })
    expect(await confirm.evaluate(el => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(await tabs.evaluate(el => el.getBoundingClientRect().top))
    await confirm.click()
    if (counts.startsWith('0 new')) {
      await expect(page.getByText('No new customers were added.')).toBeVisible()
      await expect(page.getByText(/batch ID/)).toHaveCount(0)
    } else {
      await expect(page.getByText(/batch ID/)).toBeVisible()
    }
    await page.getByRole('link', { name: 'View customers' }).click()
    for (const name of ['Test Aspen', 'Test Birch']) {
      await expect(page.getByText(name, { exact: true })).toBeVisible()
      await expect(page.getByText(name, { exact: true })).toHaveCount(1)
    }
    await expect(page.getByText('Test Repeat')).toHaveCount(0)
  }
})

test('owner previews, imports and undoes a Housecall Pro customer CSV', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const fixture = {
    name: 'sandbox-customers.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`ID,First Name,Last Name,Mobile Number,Home Number,Work Number,Email,Notes,Lead Source
FAKE-U1,Undo,Aspen,,2025550188,,undo.aspen@example.invalid,"Gate, fake",Referral
FAKE-U2,Undo,Birch,2025550189,,,undo.birch@example.invalid,Keep extra phone,Web
FAKE-U2,Undo,Repeat,2025550189,,,undo.birch@example.invalid,dup,Web
`),
  }
  await page.goto('/settings')
  const upload = page.getByLabel('Housecall Pro customers CSV')
  await upload.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await upload.setInputFiles(fixture)
  await expect(page.getByText('2 new · 1 matched · 0 skipped')).toBeVisible()
  await expect(page.getByText(/Unrecognized columns.*Lead Source/)).toBeVisible()
  await expect(page.getByText(/Matched \(not imported again\) · 1/)).toBeVisible()
  await expect(page.getByText('Chosen file: sandbox-customers.csv')).toBeVisible()
  await expect.poll(async () => upload.evaluate((el) => (el as HTMLInputElement).files?.[0]?.name ?? '')).toBe('sandbox-customers.csv')
  await expect(page.getByText('Row 4 · Undo Repeat · same HCP ID')).toBeVisible()
  await page.getByRole('button', { name: 'Confirm import' }).click()
  await expect(page.getByText(/batch ID/)).toBeVisible()
  await page.getByRole('link', { name: 'View customers' }).click()
  await expect(page.getByText('Undo Aspen', { exact: true })).toBeVisible()
  await expect(page.getByText('Undo Birch', { exact: true })).toBeVisible()
  await expect(page.getByText('+12025550188')).toBeVisible()

  await page.goto('/settings')
  const undo = page.getByRole('button', { name: 'Undo this import' }).first()
  await undo.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await expect(undo).toBeVisible()
  page.once('dialog', dialog => dialog.accept())
  await undo.click()
  await expect(page.getByText(/Import undone/)).toBeVisible()
  await page.goto('/customers')
  await expect(page.getByText('Undo Aspen', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Undo Birch', { exact: true })).toHaveCount(0)
})

test('empty uploads clear the preview without another import request', async ({ page }) => {
  await page.goto('/settings')
  const upload = page.getByLabel('Housecall Pro customers CSV')
  const file = { name: 'customers.csv', mimeType: 'text/csv' }
  const header = 'ID,First Name,Legacy field'
  let calls = 0
  page.on('request', request => {
    if (request.url().includes('/rpc/import_hcp_customers') && request.method() === 'POST') calls++
  })
  for (const csv of ['', header]) {
    await upload.setInputFiles({ ...file, buffer: Buffer.from(header + '\nabc,Test,x') })
    const confirm = page.getByRole('button', { name: 'Confirm import' })
    await expect(confirm).toBeVisible()
    const before = calls
    await upload.setInputFiles({ ...file, buffer: Buffer.from(csv) })
    await expect(page.getByText(/No customers found/)).toBeVisible()
    await expect(upload).toBeEnabled()
    await expect(confirm).toHaveCount(0)
    await expect(page.getByText(/Legacy field/)).toHaveCount(0)
    expect(calls).toBe(before)
  }
})
