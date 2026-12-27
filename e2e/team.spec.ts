import { test, expect, createUser, userClient } from './fixtures'

test('team routes refuse callers without a valid session', async ({ request, team }) => {
  const res = await request.post('/api/team/invite', { data: { orgId: team.orgId, email: 'x@example.com', role: 'tech' }, headers: { authorization: 'Bearer nope' } })
  expect(res.status()).toBe(401)
  const res2 = await request.patch('/api/team/member', { data: { orgId: team.orgId, userId: team.owner.id, role: 'tech' } })
  expect(res2.status()).toBe(401)
})

test('a tech inviting with an invalid email is refused with 403, not 400', async ({ request, team }, info) => {
  const tech = await createUser(team, 'tech', `tech-invite-${info.workerIndex}`)
  const { token } = await userClient(tech.email)
  const badEmail = await request.post('/api/team/invite', {
    data: { orgId: team.orgId, email: 'not-an-email', role: 'tech' },
    headers: { authorization: `Bearer ${token}` },
  })
  expect(badEmail.status()).toBe(403)
  const otherOrg = await request.post('/api/team/invite', {
    data: { orgId: '00000000-0000-0000-0000-000000000000', email: 'not-an-email', role: 'tech' },
    headers: { authorization: `Bearer ${token}` },
  })
  expect(otherOrg.status()).toBe(403)
})

