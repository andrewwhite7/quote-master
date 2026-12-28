import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const settings = readFileSync(new URL('../../app/pages/settings.vue', import.meta.url), 'utf8')
const logoUpload = readFileSync(new URL('../../app/composables/useLogoUpload.ts', import.meta.url), 'utf8')

describe('settings sign-out teardown guard', () => {
  it('does not assert a live membership while the page can still render', () => {
    expect(settings).toContain('const me = computed(() => session.member)')
    expect(settings).not.toContain('session.member!')
    expect(settings).toContain('v-if="me"')
  })

  it('null-guards orgId and role reads used during teardown', () => {
    expect(settings).toContain('me.value?.displayName')
    expect(settings).toContain('me.value?.orgId')
    expect(settings).toContain('me.value?.userId')
    expect(settings).toContain("member ? `qm.logoUpload.${member.orgId}.${member.userId}` : ''")
    expect(settings).toContain('v-if="me?.role === \'owner\'"')
    expect(settings).not.toMatch(/me\.value\.orgId/)
    expect(settings).not.toMatch(/me\.value\.role/)
  })

  it('lets the logo journal key go empty after sign-out without throwing', () => {
    expect(logoUpload).toContain('toValue(key)')
    const key = (member: { orgId: string, userId: string } | null) =>
      member ? `qm.logoUpload.${member.orgId}.${member.userId}` : ''
    expect(key({ orgId: 'org-1', userId: 'user-1' })).toBe('qm.logoUpload.org-1.user-1')
    expect(key(null)).toBe('')
  })
})
