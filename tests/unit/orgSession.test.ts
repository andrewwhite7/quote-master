import { describe, expect, it } from 'vitest'
import { pickMembership, queryOrgId, sameActiveOrg, signInQuery } from '../../app/utils/orgSession'
import type { Membership } from '../../app/composables/useSession'

function member(orgId: string, orgName = orgId): Membership {
  return { userId: 'u1', email: 'pat@example.com', orgId, orgName, role: 'admin', displayName: 'Pat' }
}

describe('pickMembership', () => {
  const oldest = member('org-old', 'Oldest Co')
  const invited = member('org-new', 'Invited Co')
  const list = [oldest, invited]

  it('prefers the invite org when that membership is active', () => {
    expect(pickMembership(list, 'org-new', 'org-old')?.orgId).toBe('org-new')
  })

  it('uses the stored company when the invite org is missing or not theirs', () => {
    expect(pickMembership(list, 'org-other', 'org-new')?.orgId).toBe('org-new')
    expect(pickMembership(list, '', 'org-new')?.orgId).toBe('org-new')
  })

  it('falls back to the oldest membership', () => {
    expect(pickMembership(list)?.orgId).toBe('org-old')
    expect(pickMembership([])).toBeNull()
  })
})

describe('sameActiveOrg', () => {
  it('drops a response that belongs to a company the user already left', () => {
    expect(sameActiveOrg('org-a', 'org-a')).toBe(true)
    expect(sameActiveOrg('org-a', 'org-b')).toBe(false)
    expect(sameActiveOrg('org-a', null)).toBe(false)
  })
})

describe('invite query helpers', () => {
  it('reads a single org query value', () => {
    expect(queryOrgId('abc')).toBe('abc')
    expect(queryOrgId(['abc', 'def'])).toBe('abc')
    expect(queryOrgId(undefined)).toBe('')
  })

  it('keeps org on the sign-in round trip', () => {
    expect(signInQuery({ next: '/', org: 'org-new', email: 'pat@example.com' })).toEqual({
      next: '/',
      org: 'org-new',
      email: 'pat@example.com',
    })
  })
})
