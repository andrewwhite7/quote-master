import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFinishSignIn } from '../../app/composables/useFinishSignIn'
import { endSignIn, initStore } from '../../app/composables/useStore'

vi.mock('~/composables/useStore', () => ({ endSignIn: vi.fn(), initStore: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

function setup(member: object | null, error = '') {
  const load = vi.fn().mockResolvedValue(member)
  const signOut = vi.fn()
  const replace = vi.fn()
  vi.stubGlobal('useSession', () => ({ load, session: { error }, signOut }))
  vi.stubGlobal('useRouter', () => ({ replace }))
  return { finish: useFinishSignIn(), replace, load, signOut }
}

describe('verified sign-in', () => {
  it('opens the verified company before returning to the app', async () => {
    const member = { role: 'tech', orgId: 'existing' }
    const { finish, replace, load } = setup(member)
    await finish('/signup')
    expect(load).toHaveBeenCalledWith({ afterSignIn: true, preferredOrgId: undefined })
    expect(endSignIn).toHaveBeenCalledBefore(initStore)
    expect(initStore).toHaveBeenCalledWith(member)
    expect(initStore).toHaveBeenCalledBefore(replace)
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('opens the invited company when the sign-in link names it', async () => {
    const member = { role: 'tech', orgId: 'invited' }
    const { finish, load, replace } = setup(member)
    await finish('/', 'invited')
    expect(load).toHaveBeenCalledWith({ afterSignIn: true, preferredOrgId: 'invited' })
    expect(endSignIn).toHaveBeenCalledBefore(initStore)
    expect(initStore).toHaveBeenCalledWith(member)
    expect(initStore).toHaveBeenCalledBefore(replace)
    expect(replace).toHaveBeenCalledWith('/')
  })

  it('offers setup only when membership is absent', async () => {
    const { finish, replace } = setup(null)
    await finish('/customers')
    expect(initStore).not.toHaveBeenCalled()
    expect(replace).toHaveBeenCalledWith('/onboarding')
  })

  it('stops on a membership error without offering a second company', async () => {
    const { finish, replace, signOut } = setup(null, 'Check your connection.')
    expect(await finish()).toBe('Check your connection.')
    expect(signOut).toHaveBeenCalledOnce()
    expect(replace).not.toHaveBeenCalled()
    expect(initStore).not.toHaveBeenCalled()
  })
})
