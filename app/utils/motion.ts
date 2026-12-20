// Design-system motion (docs/DESIGN-SYSTEM.md 4.4): 150ms for small state
// changes, 250ms for sheets, both ease-out. Everything is off under
// prefers-reduced-motion: reduce.

export const MOTION_FAST_MS = 150
export const MOTION_SHEET_MS = 250
export const MOTION_EASE = 'ease-out'

export const LIST_DETAIL_TRANSITION_NAME = 'list-detail'
export const SPLIT_DETAIL_TRANSITION_NAME = 'split-swap'

const LIST_PATHS = new Set(['/', '/quotes', '/jobs', '/customers', '/invoices', '/warranties'])

export function prefersReducedMotion(
  media: { matches: boolean } | null | undefined = defaultMotionMedia(),
): boolean {
  return media?.matches === true
}

function defaultMotionMedia(): { matches: boolean } | null {
  if (typeof matchMedia !== 'function') return null
  try {
    return matchMedia('(prefers-reduced-motion: reduce)')
  } catch {
    return null
  }
}

/** True when a check-draw or page transition may run. */
export function motionAllowed(reduced = prefersReducedMotion()): boolean {
  return !reduced
}

export function isListPath(path: string): boolean {
  return LIST_PATHS.has(normalizePath(path))
}

export function isDetailPath(path: string): boolean {
  const p = normalizePath(path)
  return /^\/q\/[^/]+$/.test(p)
    || /^\/jobs\/(?!new$)[^/]+$/.test(p)
    || /^\/customers\/[^/]+$/.test(p)
    || /^\/invoices\/(?!quick-bill$)[^/]+$/.test(p)
    || /^\/warranties\/[^/]+$/.test(p)
}

/** List → detail, and the matching back navigation. Tab switches stay instant. */
export function isListDetailNavigation(fromPath: string, toPath: string): boolean {
  const from = normalizePath(fromPath)
  const to = normalizePath(toPath)
  if (!from || !to || from === to) return false
  return (isListPath(from) && isDetailPath(to)) || (isDetailPath(from) && isListPath(to))
}

export type ListDetailTransition = false | {
  name: typeof LIST_DETAIL_TRANSITION_NAME
  mode: 'out-in'
  duration: number
}

/**
 * Nuxt page transition for list↔detail. False means no transition, which
 * keeps NuxtPage `:page-key` remounts and the default scroll restore.
 */
export function listDetailPageTransition(
  fromPath: string,
  toPath: string,
  reducedMotion = prefersReducedMotion(),
): ListDetailTransition {
  if (!motionAllowed(reducedMotion) || !isListDetailNavigation(fromPath, toPath)) return false
  return { name: LIST_DETAIL_TRANSITION_NAME, mode: 'out-in', duration: MOTION_FAST_MS }
}

export type ApprovalCelebrateWatch = readonly [id: string | undefined, approvedAt: string]

/**
 * Office quote editor: play the Approved check only when this quote just
 * gained an approval. A quote-id change (first hydrate or split-view swap)
 * stays still, even if the newly shown quote is already approved.
 */
export function nextCelebrateApproved(
  current: boolean,
  next: ApprovalCelebrateWatch,
  prev: ApprovalCelebrateWatch | undefined,
): boolean {
  const [id, approvedAt] = next
  const prevId = prev?.[0]
  const prevApprovedAt = prev?.[1] ?? ''
  if (id !== prevId) return false
  if (id && approvedAt && !prevApprovedAt) return true
  return current
}

/** Split-view detail pane swap. False under reduced motion. */
export function splitDetailSwapTransition(
  reducedMotion = prefersReducedMotion(),
): false | { name: typeof SPLIT_DETAIL_TRANSITION_NAME, duration: number } {
  if (!motionAllowed(reducedMotion)) return false
  return { name: SPLIT_DETAIL_TRANSITION_NAME, duration: MOTION_FAST_MS }
}

function normalizePath(path: string): string {
  const trimmed = (path || '').split('?')[0]!.split('#')[0]!.replace(/\/+$/, '')
  return trimmed || '/'
}
