import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive } from 'vue'
import { useLogoUpload } from '../../app/composables/useLogoUpload'
import type { Sync } from '../../app/utils/sync'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function setup() {
  vi.useFakeTimers()
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  })
  const status = reactive({ settingsPending: false, lastSynced: 'yesterday' })
  const sync = { status, changed() { status.settingsPending = true }, run: vi.fn() } as unknown as Sync
  const settings = { logo: 'old' }
  const remove = vi.fn()
  const upload = vi.fn<() => Promise<string>>().mockResolvedValue('new')
    .mockImplementationOnce(() => new Promise(() => {}))
  function mount() {
    const scope = effectScope()
    return { scope, ...scope.run(() => useLogoUpload('qm.logoUpload.qa', settings, sync, upload, remove))! }
  }
  return { mount, remove, settings, status, sync }
}

it.each([1, 3, 10])('recovers after a reload %is into upload and while waiting for sync', async seconds => {
  const { mount, remove, settings, status, sync } = setup()
  const first = mount()
  void first.start({} as File)
  await vi.advanceTimersByTimeAsync(seconds * 1000)
  expect(first.busy.value).toBe(true)
  first.scope.stop()
  const second = mount()
  expect(second.message.value).toContain('interrupted')
  const click = vi.fn()
  second.retry({ click } as unknown as HTMLInputElement)
  expect(click).toHaveBeenCalled()
  await second.start({} as File)
  expect(settings.logo).toBe('new')
  second.scope.stop()
  const third = mount()
  expect(third.pending.value).toBe(true)
  third.retry(null)
  expect(sync.run).toHaveBeenCalled()
  expect(remove).not.toHaveBeenCalled()
  status.settingsPending = false
  await nextTick()
  expect(third.pending.value).toBe(false)
  expect(remove).toHaveBeenCalledWith('old')
  third.scope.stop()
})

it('shows an interrupted upload once, and does not call a replaced logo interrupted', () => {
  const { mount, settings, remove } = setup()
  localStorage.setItem('qm.logoUpload.qa', '{}')
  const first = mount()
  expect(first.message.value).toContain('interrupted')
  expect(localStorage.getItem('qm.logoUpload.qa')).toBeFalsy()
  first.scope.stop()
  const again = mount()
  expect(again.message.value).toBe('')
  again.scope.stop()

  settings.logo = 'from-another-device'
  localStorage.setItem('qm.logoUpload.qa', JSON.stringify({ url: 'ours', old: 'old' }))
  const replaced = mount()
  expect(replaced.message.value).toBe('')
  expect(replaced.pending.value).toBe(false)
  expect(localStorage.getItem('qm.logoUpload.qa')).toBeFalsy()
  expect(remove).not.toHaveBeenCalled()
  replaced.clear()
  replaced.scope.stop()
})

it('does not write a finished logo into another company after a switch', async () => {
  vi.useFakeTimers()
  const data = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  })
  let orgKey = 'qm.logoUpload.org-a.user'
  const settingsA = { logo: 'logo-a' }
  const settingsB = { logo: 'logo-b' }
  const status = reactive({ settingsPending: false, lastSynced: 'yesterday' })
  const sync = { status, changed() { status.settingsPending = true }, run: vi.fn() } as unknown as Sync
  let finish: (url: string) => void = () => {}
  const upload = vi.fn(() => new Promise<string>((resolve) => { finish = resolve }))
  const scope = effectScope()
  const page = scope.run(() => useLogoUpload(
    () => orgKey,
    () => (orgKey.includes('org-a') ? settingsA : settingsB),
    sync,
    upload,
    vi.fn(),
  ))!
  void page.start({} as File)
  orgKey = 'qm.logoUpload.org-b.user'
  finish('logo-from-a')
  await vi.advanceTimersByTimeAsync(0)
  expect(settingsA.logo).toBe('logo-a')
  expect(settingsB.logo).toBe('logo-b')
  expect(localStorage.getItem('qm.logoUpload.org-b.user')).toBeFalsy()
  scope.stop()
})

it('releases a stalled upload and retries with the same file', async () => {
  const { mount, settings } = setup()
  const page = mount()
  void page.start({} as File)
  await vi.advanceTimersByTimeAsync(45000)
  expect(page.busy.value).toBe(false)
  expect(page.message.value).toContain('timed out')
  page.retry(null)
  await vi.advanceTimersByTimeAsync(0)
  expect(settings.logo).toBe('new')
  page.scope.stop()
})
