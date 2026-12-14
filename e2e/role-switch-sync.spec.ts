// Issue #106: a tech's unsynced job edit must never go up the owner path after
// the same account is switched to owner. The tech copy has prices at 0 and the
// assignment as the tech last saw it; writing it raw wiped both on the server.
import { test, expect, admin, createUser, signIn } from './fixtures'

const rand = () => Math.random().toString(36).slice(2, 8)

test('role switch with unsynced tech edits leaves server prices and assignment alone', async ({ browser, team }, info) => {
  const jobId = `j_${rand()}${rand()}`
  const now = new Date().toISOString()
  const job = {
    id: jobId, createdAt: now, updatedAt: now, status: 'scheduled',
    customer: { name: `Role Switch ${rand()}`, phone: '', email: '', address: '' },
    serviceAddress: '', description: 'Spring', scheduledDate: '', arrivalWindow: '',
    assigneeId: '', assigneeName: '',
    items: [{ id: 'li1', name: 'Single Spring Replacement', qty: 1, price: 500 }],
  }
  const { error: insertError } = await admin.from('jobs').insert({ org_id: team.orgId, id: jobId, data: job })
  expect(insertError).toBeNull()

  const tech = await createUser(team, 'tech', `tech-switch-${info.workerIndex}`)
  const { defaultBrowserType: _b, ...use } = info.project.use as Record<string, unknown>
  const ctx = await browser.newContext({ ...use, storageState: { cookies: [], origins: [] } })
  // signIn() installs an init script that no-ops service worker registration on
  // its page. Sign in on a throwaway page, then work on a fresh page in the same
  // context (the session is per context) so the service worker can register.
  const login = await ctx.newPage()
  await signIn(login, tech.email)
  await login.close()
  const page = await ctx.newPage()
  await page.goto(`/jobs/${jobId}`)
  const status = page.getByTestId('job-status')
  await expect(status).toHaveText(/Not scheduled/i, { timeout: 20_000 })

  // Same pattern as underOfflineCache in phone.spec.ts: the service worker must
  // control the page before going offline, or the offline reload below fails
  // with ERR_INTERNET_DISCONNECTED.
  await page.waitForFunction(async () => !!(await navigator.serviceWorker?.ready)?.active, null, { timeout: 15_000 })
  await page.reload()
  await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15_000 })
  await expect(page.getByTestId('job-status')).toBeVisible()

  // The tech works with no signal: an unsynced edit sits on the device.
  await ctx.setOffline(true)
  await page.getByRole('button', { name: 'Start job' }).click()
  await expect(page.getByTestId('job-status')).toContainText(/in progress/i)
  await page.evaluate(() => dispatchEvent(new Event('pagehide')))

  // Meanwhile the office reassigns the job (to the account owner) and the same
  // account is switched from tech to owner.
  const before = (await admin.from('jobs').select('data, rev').eq('org_id', team.orgId).eq('id', jobId).single()).data!
  await admin.from('jobs').update({ data: { ...before.data, assigneeId: team.owner.id, assigneeName: 'Office' } }).eq('org_id', team.orgId).eq('id', jobId)
  const reassigned = (await admin.from('jobs').select('data, rev').eq('org_id', team.orgId).eq('id', jobId).single()).data!
  await admin.from('members').update({ role: 'owner' }).eq('org_id', team.orgId).eq('user_id', tech.id)

  // Reload while still offline (the app is precached) so the page that comes
  // back is the one that syncs as an owner. Going online first lets the old
  // page sync, drop the copy and show its toast before the reload wipes it.
  await page.reload()
  // Navigation load precedes store initialization. Prove the new document
  // has restored the pending tech edit before firing the online event.
  await expect(status).toContainText(/in progress/i)
  await ctx.setOffline(false)

  // The device ends up on the office copy. Wait for that before reading the
  // server, since the server row already has price 500 at the start.
  await expect(status).toHaveText(/Not scheduled/i, { timeout: 30_000 })
  await expect(status).not.toContainText(/in progress/i)

  // The server row is checked first and does not depend on the toast.
  const after = (await admin.from('jobs').select('data, rev').eq('org_id', team.orgId).eq('id', jobId).single()).data!
  expect(after.data.items[0].price).toBe(500)
  expect(after.data.assigneeId).toBe(team.owner.id)
  expect(after.data.status).toBe('scheduled')
  expect(after.rev).toBe(reassigned.rev)

  // The person is told the edit was dropped. Checked after the server asserts so
  // those always run. Filtered to visible so the hidden role="alert" copy of the
  // text doesn't cause a strict-mode violation and DOM order doesn't matter.
  await expect(page.getByRole('region', { name: /Notifications/ }).getByText(/Couldn't upload/)).toBeVisible({ timeout: 10_000 })
  await ctx.close()
})
