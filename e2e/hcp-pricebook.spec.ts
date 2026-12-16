import { isolatedTest as test, expect, admin, coverCompany, createUser, userClient, type Team } from './fixtures'

// Obviously fake rows. Real Housecall headers, no real prices.
const fixture = {
  name: 'fake-pricebook.csv',
  mimeType: 'text/csv',
  buffer: Buffer.from(`industry,industry_uuid,category,subcategory_1,uuid,name,description,price,cost,taxable,unit_of_measure,task_code,online_booking_enabled,Favorite Color
Fake Trade,ind-fake,Springs,Torsion,uuid-fake-aaa,Fake Spring Swap,"Replace springs, fake only","$1,234.50",100.00,No,each,FAKE-1,false,blue
Fake Trade,ind-fake,Springs,Torsion,uuid-fake-aaa,Fake Spring Swap,"Replace springs, fake only","$1,234.50",100.00,No,each,FAKE-1,false,blue
Fake Trade,ind-fake,Hardware,,uuid-fake-bbb,Fake Roller,Nylon roller,12.10,4.05,Yes,each,FAKE-2,true,red
Fake Trade,ind-fake,Misc,,uuid-fake-ccc,Fake Bad Price,nope,12.345,1.00,No,each,FAKE-3,false,green
Fake Trade,ind-fake,Misc,,,Fake No Id,no key,5.00,1.00,No,each,,false,yellow
`),
}

const cents = (n: number) => Math.round(Number(n) * 100)

test('owner previews, imports and re-imports a fake Housecall price book', async ({ page, team }) => {
  await page.setViewportSize({ width: 375, height: 667 })
  await page.goto('/settings')
  const upload = page.getByLabel('Housecall Pro price book CSV')
  await upload.evaluate(el => el.scrollIntoView({ block: 'center' }))
  await upload.setInputFiles(fixture)
  await expect(page.getByText('2 new · 0 will update · 1 unchanged · 2 skipped')).toBeVisible()
  await expect(page.getByText(/more than 2 decimal places/)).toBeVisible()
  await expect(page.getByText(/Unrecognized columns.*Favorite Color/)).toBeVisible()
  const confirm = page.getByRole('button', { name: 'Confirm price book import' })
  const tabs = page.getByRole('navigation', { name: 'Tabs' })
  await expect(confirm).toBeInViewport({ ratio: 1 })
  expect(await confirm.evaluate(el => el.getBoundingClientRect().bottom))
    .toBeLessThanOrEqual(await tabs.evaluate(el => el.getBoundingClientRect().top))
  await confirm.click()
  await expect(page.getByText(/batch ID/)).toBeVisible()

  await page.getByRole('link', { name: 'View price book' }).click()
  await page.getByPlaceholder('Search items').fill('Fake')
  await expect(page.getByText('Fake Spring Swap', { exact: true })).toHaveCount(1)
  await expect(page.getByText('Fake Roller', { exact: true })).toHaveCount(1)
  await expect(page.getByText('$1,234.50')).toBeVisible()
  await expect(page.getByText('$12.10')).toBeVisible()
  await expect(page.getByText('Fake Bad Price')).toHaveCount(0)
  await expect(page.getByText('Fake No Id')).toHaveCount(0)

  const { data: imported } = await admin.from('catalog_items').select('data, org_id').eq('org_id', team.orgId)
  const byName = Object.fromEntries((imported ?? []).map(row => [row.data.name, row]))
  expect(byName['Fake Spring Swap'].org_id).toBe(team.orgId)
  expect(cents(byName['Fake Spring Swap'].data.price)).toBe(123450)
  expect(cents(byName['Fake Roller'].data.price)).toBe(1210)
  expect(cents(byName['Fake Roller'].data.cost)).toBe(405)
  expect(byName['Fake Bad Price']).toBeUndefined()

  await page.goto('/settings')
  await upload.setInputFiles(fixture)
  await expect(page.getByText('0 new · 0 will update · 3 unchanged · 2 skipped')).toBeVisible()
  await page.getByRole('button', { name: 'Confirm price book import' }).click()
  await expect(page.getByText('No price book items were changed.')).toBeVisible()
  await expect(page.getByText(/batch ID/)).toHaveCount(0)

  await page.goto('/pricebook')
  await page.getByPlaceholder('Search items').fill('Fake')
  await expect(page.getByText('Fake Spring Swap', { exact: true })).toHaveCount(1)
  await expect(page.getByText('Fake Roller', { exact: true })).toHaveCount(1)
})

test('a second company cannot see or undo the first company batch', async ({ page, team }) => {
  let other: Team | undefined
  try {
    await page.goto('/settings')
    const upload = page.getByLabel('Housecall Pro price book CSV')
    await upload.setInputFiles(fixture)
    await expect(page.getByText('2 new · 0 will update · 1 unchanged · 2 skipped')).toBeVisible()
    await page.getByRole('button', { name: 'Confirm price book import' }).click()
    const batchText = await page.getByText(/batch ID/).textContent()
    const batch = batchText!.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)![0]

    const { data: org, error } = await admin.from('organizations')
      .insert({ name: `E2E price book other ${Date.now()}` }).select('id').single()
    if (error) throw error
    other = { orgId: org.id, owner: { id: '', email: '' }, statePath: '', users: [] }
    await coverCompany(org.id)
    other.owner = await createUser(other, 'owner', 'pricebook-other')
    const { db } = await userClient(other.owner.email)

    const { data: seen, error: readError } = await db.from('catalog_items').select('id, org_id').eq('org_id', team.orgId)
    expect(readError).toBeNull()
    expect(seen ?? []).toEqual([])
    const { data: byBatch, error: batchError } = await db.from('catalog_items').select('id, hcp_batch_id').eq('hcp_batch_id', batch)
    expect(batchError).toBeNull()
    expect(byBatch ?? []).toEqual([])

    const { data: undo, error: undoError } = await db.rpc('undo_hcp_pricebook', { batch })
    expect(undoError).toBeNull()
    expect(undo).toMatchObject({ removed: 0, restored: 0 })

    const { data: still } = await admin.from('catalog_items').select('id, data, deleted').eq('org_id', team.orgId).eq('hcp_batch_id', batch)
    const live = (still ?? []).filter(row => !row.deleted)
    expect(live).toHaveLength(2)
    expect(cents(live.find(row => row.data.name === 'Fake Spring Swap')!.data.price)).toBe(123450)
  } finally {
    if (other?.orgId) await admin.from('organizations').delete().eq('id', other.orgId)
    for (const id of other?.users ?? []) await admin.auth.admin.deleteUser(id)
  }
})

const updateFixture = {
  name: 'fake-pricebook-update.csv',
  mimeType: 'text/csv',
  buffer: Buffer.from(`industry,industry_uuid,category,subcategory_1,uuid,name,description,price,cost,taxable,unit_of_measure,task_code,online_booking_enabled
Fake Trade,ind-fake,Springs,Torsion,uuid-fake-aaa,Fake Spring Swap,"Replace springs, fake only",1234.50,100.00,No,each,FAKE-1,false
Fake Trade,ind-fake,Hardware,,uuid-fake-bbb,Fake Roller,Nylon roller,13.20,4.05,Yes,each,FAKE-2,true
Fake Trade,ind-fake,Hardware,,uuid-fake-ddd,Fake Hinge,Fake hinge only,7.25,1.00,Yes,each,FAKE-4,false
`),
}

test('an update writes the new price and Undo from Settings puts it back', async ({ page, team }) => {
  await page.goto('/settings')
  const upload = page.getByLabel('Housecall Pro price book CSV')
  await upload.setInputFiles(fixture)
  await expect(page.getByText('2 new · 0 will update · 1 unchanged · 2 skipped')).toBeVisible()
  await page.getByRole('button', { name: 'Confirm price book import' }).click()
  await expect(page.getByText(/batch ID/)).toBeVisible()

  await page.goto('/pricebook')
  await page.getByPlaceholder('Search items').fill('Fake Roller')
  await expect(page.getByText('$12.10')).toBeVisible()

  await page.goto('/settings')
  await expect(page.getByRole('button', { name: /Undo price book batch/ })).toBeVisible()
  await upload.setInputFiles(updateFixture)
  await expect(page.getByText('1 new · 1 will update · 1 unchanged · 0 skipped')).toBeVisible()
  await page.getByRole('button', { name: 'Confirm price book import' }).click()
  await expect(page.getByText(/batch ID/)).toBeVisible()

  await page.goto('/pricebook')
  await page.getByPlaceholder('Search items').fill('Fake')
  await expect(page.getByText('$13.20')).toBeVisible()
  await expect(page.getByText('Fake Hinge', { exact: true })).toHaveCount(1)
  await expect(page.getByText('$12.10')).toHaveCount(0)

  const readItems = () => admin.from('catalog_items').select('id, data, deleted, hcp_batch_id')
    .eq('org_id', team.orgId).order('id').throwOnError()
  const during = await readItems()
  const roller = (during.data ?? []).find(row => row.data.name === 'Fake Roller')
  const hinge = (during.data ?? []).find(row => row.data.name === 'Fake Hinge')
  expect(cents(roller!.data.price)).toBe(1320)
  expect(cents(hinge!.data.price)).toBe(725)

  await page.goto('/settings')
  const undo = page.getByRole('button', { name: `Undo price book batch ${hinge!.hcp_batch_id}`, exact: true })
  await expect(undo).toBeEnabled()
  const undoCalls: string[] = []
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/rpc/undo_hcp_pricebook')) {
      undoCalls.push(request.postDataJSON().batch)
    }
  })

  const cancelled = page.waitForEvent('dialog').then(async dialog => {
    await dialog.dismiss()
    expect(dialog.type()).toBe('confirm')
    expect(dialog.message()).toContain('Undo this import?')
  })
  await Promise.all([cancelled, undo.click()])
  await expect(undo).toBeEnabled()
  expect((await readItems()).data).toEqual(during.data)
  expect(undoCalls).toEqual([])

  page.once('dialog', dialog => dialog.accept())
  await undo.click()
  await expect(page.getByText(/Import undone/)).toBeVisible()
  expect(undoCalls).toEqual([hinge!.hcp_batch_id])

  await page.goto('/pricebook')
  await page.getByPlaceholder('Search items').fill('Fake')
  await expect(page.getByText('$12.10')).toBeVisible()
  await expect(page.getByText('$13.20')).toHaveCount(0)
  await expect(page.getByText('Fake Hinge')).toHaveCount(0)

  const after = await admin.from('catalog_items').select('data, deleted').eq('org_id', team.orgId)
  const rollerAfter = (after.data ?? []).find(row => row.data.name === 'Fake Roller' && !row.deleted)
  expect(cents(rollerAfter!.data.price)).toBe(1210)
  expect((after.data ?? []).filter(row => row.data.name === 'Fake Hinge' && !row.deleted)).toHaveLength(0)
})

test('empty price book uploads clear the preview without another import request', async ({ page }) => {
  await page.goto('/settings')
  const upload = page.getByLabel('Housecall Pro price book CSV')
  const file = { name: 'pricebook.csv', mimeType: 'text/csv' }
  const header = 'uuid,name,price,Favorite Color'
  let calls = 0
  page.on('request', request => {
    if (request.url().includes('/rpc/import_hcp_pricebook') && request.method() === 'POST') calls++
  })
  for (const csv of ['', header]) {
    await upload.setInputFiles({ ...file, buffer: Buffer.from(header + '\nuuid-fake-1,Fake Spring,10.00,blue') })
    const confirm = page.getByRole('button', { name: 'Confirm price book import' })
    await expect(confirm).toBeVisible()
    const before = calls
    await upload.setInputFiles({ ...file, buffer: Buffer.from(csv) })
    await expect(page.getByText('No price book items found. Check your CSV headers.')).toBeVisible()
    await expect(upload).toBeEnabled()
    await expect(confirm).toHaveCount(0)
    await expect(page.getByText(/Favorite Color/)).toHaveCount(0)
    expect(calls).toBe(before)
  }
})
