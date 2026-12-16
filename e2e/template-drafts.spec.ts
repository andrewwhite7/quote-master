import { isolatedTest as test, expect, admin, coverCompany, createUser, userClient, type Team } from './fixtures'

function fakeQuote(orgId: string, id: string, number: number, status: string, ids: string[], picked: boolean, customerName: string) {
  return {
    org_id: orgId,
    id,
    number,
    deleted: false,
    data: {
      id,
      number,
      status,
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-02T00:00:00.000Z',
      title: `${customerName} springs`,
      note: 'Secret note about the dog',
      showItems: false,
      customer: { name: customerName, phone: '555-0199', email: 'secret@example.test', address: '9 Secret Lane' },
      options: [
        { id: 'opt-g', tier: 'Good', name: `${customerName} standard`, features: [], items: [{ id: `${id}-g`, catalogId: ids[0], name: `${customerName} line`, qty: 1, price: 99999 }] },
        { id: 'opt-b', tier: 'Better', name: `${customerName} heavy`, features: [], items: [{ id: `${id}-b`, catalogId: ids[1], name: `${customerName} line`, qty: 1, price: 99999 }] },
        { id: 'opt-t', tier: 'Best', name: `${customerName} premium`, features: [], items: [{ id: `${id}-t`, catalogId: ids[2], name: `${customerName} line`, qty: 1, price: 99999 }] },
      ],
      addOns: [{ id: 'ao-r', catalogId: ids[3], name: `${customerName} roller`, price: 99999, selected: true }],
      ...(picked ? { approval: { optionId: 'opt-b', addOnIds: ['ao-r'], total: 99999, signedName: customerName, at: '2026-02-02T00:00:00.000Z' } } : {}),
    },
  }
}

async function insertFakeQuotes(orgId: string, ids: string[], prefix: string, customerName: string) {
  const rows = [
    ...Array.from({ length: 7 }, (_, index) => fakeQuote(orgId, `${prefix}-a-${index}`, 88000 + index, 'approved', ids, true, customerName)),
    ...Array.from({ length: 2 }, (_, index) => fakeQuote(orgId, `${prefix}-s-${index}`, 88100 + index, 'sent', ids, false, customerName)),
    fakeQuote(orgId, `${prefix}-draft`, 88200, 'draft', ids, false, customerName),
    fakeQuote(orgId, `${prefix}-declined`, 88201, 'declined', ids, true, customerName),
  ]
  const { error } = await admin.from('quotes').insert(rows)
  if (error) throw error
}

async function insertFakeCatalog(orgId: string) {
  const specs = [
    { id: 'fake-s1', name: 'Fake Spring Standard', category: 'Springs', price: 100, cost: 10 },
    { id: 'fake-s2', name: 'Fake Spring Heavy', category: 'Springs', price: 150.5, cost: 20 },
    { id: 'fake-s3', name: 'Fake Spring Premium', category: 'Springs', price: 200, cost: 30 },
    { id: 'fake-r1', name: 'Fake Roller', category: 'Hardware', price: 12.1, cost: 4.05 },
  ]
  const { error } = await admin.from('catalog_items').insert(specs.map((item, index) => ({
    org_id: orgId,
    id: item.id,
    position: 80 + index,
    deleted: false,
    data: { ...item, description: 'Fake only' },
  })))
  if (error) throw error
  return specs.map(item => item.id)
}

// Obviously fake rows. Real Housecall headers, no real prices or customers.
const fixture = {
  name: 'fake-pricebook.csv',
  mimeType: 'text/csv',
  buffer: Buffer.from(`industry,industry_uuid,category,subcategory_1,uuid,name,description,price,cost,taxable,unit_of_measure,task_code,online_booking_enabled
Fake Trade,ind-fake,Springs,Torsion,uuid-fake-s1,Fake Spring Standard,Fake only,100.00,10.00,No,each,FAKE-S1,false
Fake Trade,ind-fake,Springs,Torsion,uuid-fake-s2,Fake Spring Heavy,Fake only,150.50,20.00,No,each,FAKE-S2,false
Fake Trade,ind-fake,Springs,Torsion,uuid-fake-s3,Fake Spring Premium,Fake only,200.00,30.00,No,each,FAKE-S3,false
Fake Trade,ind-fake,Hardware,,uuid-fake-r1,Fake Roller,Fake roller only,12.10,4.05,Yes,each,FAKE-R1,true
`),
}

test('settings opens the review screen and an empty import does not call the model', async ({ page }) => {
  await page.goto('/settings')
  await page.getByRole('link', { name: 'Review draft templates' }).click()
  await expect(page.getByRole('heading', { name: 'Draft templates' })).toBeVisible()
  await page.getByRole('button', { name: 'Draft templates' }).click()
  await expect(page.getByText('Import a price book before drafting templates.')).toBeVisible()
})

test('owner reviews mocked drafts, saves one, and another company cannot see them', async ({ page, team }) => {
  test.slow()
  page.on('dialog', dialog => void dialog.accept())
  await page.goto('/settings')
  const upload = page.getByLabel('Housecall Pro price book CSV')
  await upload.setInputFiles(fixture)
  await expect(page.getByText('4 new · 0 will update · 0 unchanged · 0 skipped')).toBeVisible()
  await page.getByRole('button', { name: 'Confirm price book import' }).click()
  await expect(page.getByRole('link', { name: 'Draft templates from this import' })).toBeVisible()

  const { data: catalog, error: catalogError } = await admin.from('catalog_items').select('id, data').eq('org_id', team.orgId)
  if (catalogError) throw catalogError
  const byName = Object.fromEntries((catalog ?? []).map(row => [row.data.name, row]))
  const ids = ['Fake Spring Standard', 'Fake Spring Heavy', 'Fake Spring Premium', 'Fake Roller'].map(name => byName[name].id)
  const { error: jobError } = await admin.from('jobs').insert({
    org_id: team.orgId,
    id: 'job-fake-draft',
    data: {
      id: 'job-fake-draft',
      source: 'housecall',
      status: 'completed',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      customer: { name: 'Fake Customer', phone: '', email: '', address: '' },
      serviceAddress: '1 Fake St',
      description: 'Fake imported job',
      items: ids.map(id => ({ id: `line-${id}`, catalogId: id, name: 'x', qty: 1, price: 1 })),
      scheduledDate: '2026-01-01',
      arrivalWindow: '',
      assigneeId: '',
      assigneeName: '',
    },
  })
  if (jobError) throw jobError
  await insertFakeQuotes(team.orgId, ids, 'both', 'Secret Person')

  await page.getByRole('link', { name: 'Draft templates from this import' }).click()
  const spring = page.locator('article').filter({ hasText: 'Three spring options plus a roller add-on' })
  await expect(spring).toBeVisible({ timeout: 20_000 })
  const evidence = spring.locator('.evidence')
  await expect(spring.getByText('Three spring options plus a roller add-on')).toBeVisible()
  await expect(spring.locator('.lines li', { hasText: 'Fake Spring Standard' }).first()).toBeVisible()
  await expect(evidence.getByRole('listitem').filter({ hasText: 'Fake Roller' })).toBeVisible()
  await expect(spring.getByText('Seen together on 7 accepted quotes.')).toBeVisible()
  await expect(spring.getByText('Also seen together on 2 sent quotes.')).toBeVisible()
  await expect(spring.getByText('Customers picked Better on 7 accepted quotes.')).toBeVisible()
  await expect(spring.getByText('Seen together on 1 imported job.')).toBeVisible()
  await expect(page.getByText('Secret Person')).toHaveCount(0)
  await expect(page.getByText('99999')).toHaveCount(0)
  await expect(spring.locator('.lines li', { hasText: '$100' }).first()).toBeVisible()
  await expect(spring.locator('.lines li', { hasText: '$150.50' }).first()).toBeVisible()
  await expect(spring.locator('.lines li', { hasText: '$200' }).first()).toBeVisible()
  await expect(evidence.getByRole('listitem').filter({ hasText: '$12.10' })).toBeVisible()
  await expect(page.getByText('Invented package')).toHaveCount(0)
  const discard = page.locator('article').filter({ hasText: 'A second draft to discard' })
  await expect(discard).toBeVisible()

  await page.goto('/pricebook?tab=templates')
  await expect(page.getByText('Fake spring package')).toHaveCount(0)
  await expect(page.getByText('Fake discard me')).toHaveCount(0)

  await page.goto('/template-drafts')
  await expect(spring).toBeVisible()
  await spring.getByLabel('Filter price book').fill('cycle')
  const firstOption = spring.locator('section.option').first()
  await firstOption.getByRole('button', { name: 'Add an item from the price book' }).click()
  const menu = firstOption.getByRole('listbox', { name: 'Add an item from the price book' })
  const optionLabels = await menu.getByRole('option').allTextContents()
  expect(optionLabels[0]).not.toBe('High-Cycle Springs - Single')
  const optionLines = firstOption.locator('.lines li')
  const before = await optionLines.count()
  const springs = menu.getByRole('option', { name: 'High-Cycle Springs - Single', exact: true })
  await springs.click()
  const added = optionLines.filter({ hasText: 'High-Cycle Springs - Single' })
  await expect(added).toHaveCount(1)
  await expect(added).toContainText('$999')
  await expect(added).not.toContainText('After-Hours')
  expect(await optionLines.count()).toBe(before + 1)
  await springs.click()
  await expect(added).toHaveCount(2)
  expect(await optionLines.count()).toBe(before + 2)
  await added.first().getByRole('button', { name: 'Remove' }).click()
  await expect(added).toHaveCount(1)
  expect(await optionLines.count()).toBe(before + 1)
  await spring.getByLabel('Filter price book').fill('')
  await spring.getByLabel('Template name').fill('Fake saved springs')
  const save = spring.getByRole('button', { name: 'Save as template' })
  await save.evaluate(el => el.scrollIntoView({ block: 'center' }))
  expect(await save.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
  const tabs = page.getByRole('navigation', { name: 'Tabs' })
  if (await tabs.isVisible()) {
    expect(await save.evaluate(el => el.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(await tabs.evaluate(el => el.getBoundingClientRect().top) + 1)
  }
  await save.click()
  await expect(page.getByText(/Saved/)).toBeVisible()
  await discard.getByRole('button', { name: 'Discard draft' }).click()
  await expect(page.getByText('Draft discarded')).toBeVisible()

  await page.goto('/pricebook?tab=templates')
  await expect(page.getByText('Fake saved springs')).toBeVisible()
  await expect(page.getByText('Fake discard me')).toHaveCount(0)

  const { data: live } = await admin.from('templates').select('data').eq('org_id', team.orgId)
  const saved = (live ?? []).find(row => row.data.name === 'Fake saved springs')
  expect(saved).toBeTruthy()
  const catalogById = Object.fromEntries((catalog ?? []).map(row => [row.id, row.data]))
  const savedLines = saved!.data.options.flatMap(option => option.items)
  const highCycle = savedLines.filter(line => line.name === 'High-Cycle Springs - Single')
  expect(highCycle).toHaveLength(1)
  expect(highCycle[0].price).toBe(999)
  const highCycleItem = (catalog ?? []).map(row => row.data).find(item => item.name === 'High-Cycle Springs')
  const singlePrice = highCycleItem.variants.find((variant: { id: string, price: number }) => variant.id === 'single').price
  const expectedTotal = ['Fake Spring Standard', 'Fake Spring Heavy', 'Fake Spring Premium']
    .reduce((sum, name) => sum + byName[name].data.price, 0) + singlePrice
  const savedTotal = savedLines.reduce((sum, line) => sum + line.price * line.qty, 0)
  expect(savedTotal).toBe(expectedTotal)
  for (const line of savedLines) {
    const item = catalogById[line.catalogId]
    const variant = line.variantId ? item.variants?.find(entry => entry.id === line.variantId) : undefined
    expect(line.price).toBe(variant ? variant.price : item.price)
    expect(line.price).not.toBe(1)
  }
  expect(saved!.data.addOnIds).toContain(byName['Fake Roller'].id)
  expect((live ?? []).some(row => row.data.name === 'Fake discard me')).toBe(false)

  const { data: drafts } = await admin.from('template_drafts').select('id, status').eq('org_id', team.orgId)
  expect((drafts ?? []).map(row => row.status).sort()).toEqual(['discarded', 'saved'])

  let other: Team | undefined
  try {
    const tech = await createUser(team, 'tech', 'draft-tech')
    const techClient = await userClient(tech.email)
    const techRead = await techClient.db.from('template_drafts').select('id, status')
    expect(techRead.error).toBeNull()
    expect(techRead.data ?? []).toEqual([])
    const techSave = await techClient.db.rpc('save_template_draft', { p_id: drafts![0]!.id, p_template: saved!.data })
    expect(techSave.error).toBeTruthy()

    const adminUser = await createUser(team, 'admin', 'draft-admin')
    const adminClient = await userClient(adminUser.email)
    const adminRead = await adminClient.db.from('template_drafts').select('id').eq('org_id', team.orgId)
    expect(adminRead.error).toBeNull()
    expect(adminRead.data ?? []).toHaveLength(2)

    const { data: org, error } = await admin.from('organizations').insert({ name: `E2E drafts other ${Date.now()}` }).select('id').single()
    if (error) throw error
    other = { orgId: org.id, owner: { id: '', email: '' }, statePath: '', users: [] }
    await coverCompany(org.id)
    other.owner = await createUser(other, 'owner', 'draft-other')
    const { db, token } = await userClient(other.owner.email)
    const seen = await db.from('template_drafts').select('id, status')
    expect(seen.error).toBeNull()
    expect(seen.data ?? []).toEqual([])
    const blocked = await db.rpc('save_template_draft', { p_id: drafts![0]!.id, p_template: saved!.data })
    expect(blocked.error).toBeTruthy()
    const refused = await page.request.post('/api/template-drafts', { headers: { Authorization: `Bearer ${token}` } })
    expect(refused.status()).toBe(400)
    const still = await admin.from('template_drafts').select('id').eq('org_id', team.orgId)
    expect(still.data ?? []).toHaveLength(2)
    const theirs = await admin.from('template_drafts').select('id').eq('org_id', other.orgId)
    expect(theirs.data ?? []).toEqual([])
  } finally {
    if (other?.orgId) await admin.from('organizations').delete().eq('id', other.orgId)
    for (const id of other?.users ?? []) await admin.auth.admin.deleteUser(id)
  }
})

test('quotes alone draft templates, and another company’s quotes are not counted', async ({ page, team }) => {
  test.slow()
  const ids = await insertFakeCatalog(team.orgId)
  await insertFakeQuotes(team.orgId, ids, 'quotes', 'Secret Person')

  let otherId = ''
  try {
    const { data: org, error } = await admin.from('organizations').insert({ name: `E2E quote drafts other ${Date.now()}` }).select('id').single()
    if (error) throw error
    otherId = org.id
    await coverCompany(org.id)
    await insertFakeCatalog(otherId)
    await insertFakeQuotes(otherId, ids, 'other', 'Other Company Secret')

    await page.goto('/template-drafts')
    await page.getByRole('button', { name: 'Draft templates' }).click()
    const spring = page.locator('article').filter({ hasText: 'Three spring options plus a roller add-on' })
    await expect(spring).toBeVisible({ timeout: 20_000 })
    await expect(spring.getByText('Seen together on 7 accepted quotes.')).toBeVisible()
    await expect(spring.getByText('Also seen together on 2 sent quotes.')).toBeVisible()
    await expect(spring.getByText('Customers picked Better on 7 accepted quotes.')).toBeVisible()
    await expect(spring.getByText('imported job')).toHaveCount(0)
    await expect(spring.locator('.lines li', { hasText: '$100' }).first()).toBeVisible()
    await expect(spring.locator('.lines li', { hasText: '$150.50' }).first()).toBeVisible()
    await expect(spring.locator('.lines li', { hasText: '$200' }).first()).toBeVisible()
    await expect(spring.locator('.evidence').getByRole('listitem').filter({ hasText: '$12.10' })).toBeVisible()
    await expect(page.getByText('Secret Person')).toHaveCount(0)
    await expect(page.getByText('Other Company Secret')).toHaveCount(0)
    await expect(page.getByText('99999')).toHaveCount(0)
    await expect(page.getByText('secret@example.test')).toHaveCount(0)

    const { data: live } = await admin.from('templates').select('data').eq('org_id', team.orgId)
    expect((live ?? []).some(row => row.data.name === 'Fake spring package')).toBe(false)
    const { data: pending } = await admin.from('template_drafts').select('id, status').eq('org_id', team.orgId).eq('status', 'pending')
    expect(pending ?? []).not.toHaveLength(0)
    const { data: theirs } = await admin.from('template_drafts').select('id').eq('org_id', otherId)
    expect(theirs ?? []).toEqual([])
  } finally {
    if (otherId) await admin.from('organizations').delete().eq('id', otherId)
  }
})
