// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { bindFocusRefresh } from '../../app/utils/focusRefresh'

afterEach(() => {
  vi.useRealTimers()
})

it('refreshes on window focus and when the tab becomes visible, then unsubscribes', () => {
  vi.useFakeTimers()
  const refresh = vi.fn()
  const stop = bindFocusRefresh(refresh, { waitMs: 2000 })

  window.dispatchEvent(new Event('focus'))
  expect(refresh).toHaveBeenCalledTimes(1)

  window.dispatchEvent(new Event('focus'))
  expect(refresh).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(2000)
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
  expect(refresh).toHaveBeenCalledTimes(2)

  stop()
  vi.advanceTimersByTime(2000)
  window.dispatchEvent(new Event('focus'))
  document.dispatchEvent(new Event('visibilitychange'))
  expect(refresh).toHaveBeenCalledTimes(2)
})

it('does not refresh while hidden or while the skip guard is set', () => {
  const refresh = vi.fn()
  let skip = true
  const stop = bindFocusRefresh(refresh, { waitMs: 0, shouldSkip: () => skip })

  window.dispatchEvent(new Event('focus'))
  expect(refresh).not.toHaveBeenCalled()

  skip = false
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
  document.dispatchEvent(new Event('visibilitychange'))
  window.dispatchEvent(new Event('focus'))
  expect(refresh).not.toHaveBeenCalled()

  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
  expect(refresh).toHaveBeenCalledTimes(1)
  stop()
})
