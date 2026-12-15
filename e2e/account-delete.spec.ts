// Deletes a throwaway user this test creates on the dev project. The company is
// marked qa_sandbox and named like the QA setup leftovers. It is not the shared
// QA Sandbox company, and it is not a real customer company.
import { test, expect, admin, coverCompany, signIn, E2E_PASSWORD } from './fixtures'

test.use({ signedIn: false })

test('the last member can delete their account and the company', async ({ page }) => {
  test.setTimeout(60_000)
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const email = `e2e-delete-${stamp}@example.com`
  const companyName = `E2E QA Sandbox delete ${stamp}`
  let orgId = ''
  let userId = ''
  try {
    const { data: org, error: orgError } = await admin.from('organizations')
      .insert({ name: companyName, qa_sandbox: true }).select('id').single()
    if (orgError) throw orgError
    orgId = org.id
    await coverCompany(orgId)
    const { data: created, error: userError } = await admin.auth.admin.createUser({ email, password: E2E_PASSWORD, email_confirm: true })
    if (userError || !created.user) throw userError ?? new Error('no user')
    userId = created.user.id
    const { error: memberError } = await admin.from('members').insert({
      org_id: orgId, user_id: userId, role: 'owner', email, active: true,
    })
    if (memberError) throw memberError
    const { error: customerError } = await admin.from('customers').insert({
      org_id: orgId, id: `e2e-${stamp}`, data: { name: 'Delete Me' },
    })
    if (customerError) throw customerError

    await signIn(page, email)
    await page.evaluate(async () => {
      localStorage.setItem('qm.billing.snapshot', 'should-clear')
      await new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('qm-photos', 1)
        open.onupgradeneeded = () => {
          const db = open.result
          if (!db.objectStoreNames.contains('photos')) db.createObjectStore('photos', { keyPath: 'key' })
        }
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction('photos', 'readwrite')
          tx.objectStore('photos').put({ key: 'e2e', orgId: 'x', id: 'e2e', status: 'queued' })
          tx.oncomplete = () => { db.close(); resolve() }
          tx.onerror = () => reject(tx.error)
        }
        open.onerror = () => reject(open.error)
      })
    })

    await page.goto('/settings')
    await page.getByRole('button', { name: /Permanently remove your sign-in/ }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.locator('strong', { hasText: companyName })).toBeVisible()
    await expect(dialog.getByText(/all of its data will be deleted/i)).toBeVisible()
    await dialog.getByLabel('Type DELETE to confirm').fill('DELETE')
    await dialog.getByLabel(`Type ${companyName} to confirm`).fill(companyName)
    await dialog.getByRole('button', { name: 'Delete my account' }).click()
    await expect(page).toHaveURL(/\/login/)
    await expect(page.getByText('Your account was deleted')).toBeVisible()

    expect(await page.evaluate(() => localStorage.getItem('qm.billing.snapshot'))).toBeNull()
    expect(await page.evaluate(() => localStorage.getItem('qm.membership'))).toBeNull()
    const dbNames = await page.evaluate(async () => (await indexedDB.databases?.() ?? []).map((db) => db.name))
    expect(dbNames).not.toContain('qm-photos')

    expect((await admin.from('organizations').select('id').eq('id', orgId)).data).toEqual([])
    expect((await admin.from('customers').select('id').eq('org_id', orgId)).data).toEqual([])
    expect((await admin.from('members').select('user_id').eq('user_id', userId)).data).toEqual([])
    const lookup = await admin.auth.admin.getUserById(userId)
    expect(lookup.data.user).toBeNull()
  } finally {
    if (orgId) await admin.from('organizations').delete().eq('id', orgId)
    if (userId) await admin.auth.admin.deleteUser(userId)
  }
})
