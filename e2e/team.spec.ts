import { test, expect } from './fixtures'

test('team routes refuse callers without a valid session', async ({ request, team }) => {
  const res = await request.post('/api/team/invite', { data: { orgId: team.orgId, email: 'x@example.com', role: 'tech' }, headers: { authorization: 'Bearer nope' } })
  expect(res.status()).toBe(401)
  const res2 = await request.patch('/api/team/member', { data: { orgId: team.orgId, userId: team.owner.id, role: 'tech' } })
  expect(res2.status()).toBe(401)
})
