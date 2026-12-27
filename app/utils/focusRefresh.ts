/**
 * Re-run `refresh` when the window is focused or the tab becomes visible.
 * Throttled so flipping between tabs does not spam the network, and skipped
 * while `shouldSkip` is true (open sheets, in-progress edits).
 */
export function bindFocusRefresh(
  refresh: () => void,
  opts: { waitMs?: number, shouldSkip?: () => boolean } = {},
) {
  const waitMs = opts.waitMs ?? 2000
  let last = 0
  const run = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    if (opts.shouldSkip?.()) return
    const now = Date.now()
    if (now - last < waitMs) return
    last = now
    refresh()
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') run()
  }
  window.addEventListener('focus', run)
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    window.removeEventListener('focus', run)
    document.removeEventListener('visibilitychange', onVisible)
  }
}
