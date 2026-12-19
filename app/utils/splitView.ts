// List + detail split view for Jobs, Quotes, and Customers (issue #151).
// Wide screens (1024px+, iPad landscape and desktop) show the list beside
// the selected record. Narrower screens keep the current list → full-screen
// detail flow. Detail URLs stay canonical so deep links, reload, and Back work.

export const SPLIT_MIN_WIDTH = 1024
export const SPLIT_LIST_MIN_PX = 360
export const SPLIT_LIST_MAX_PX = 400
export const SPLIT_LIST_WIDTH_PX = 380

export type SplitKind = 'jobs' | 'quotes' | 'customers'
export type SplitPane = 'list' | 'detail'

export const SPLIT_EMPTY: Record<SplitKind, { icon: string, title: string, body: string }> = {
  jobs: { icon: 'i-lucide-calendar', title: 'Select a job', body: 'Choose a job from the list to see it here.' },
  quotes: { icon: 'i-lucide-file-text', title: 'Select a quote', body: 'Choose a quote from the list to see it here.' },
  customers: { icon: 'i-lucide-contact', title: 'Select a customer', body: 'Choose a customer from the list to see it here.' },
}

export function isSplitWidth(width: number): boolean {
  return Number.isFinite(width) && width >= SPLIT_MIN_WIDTH
}

export function splitListWidth(viewportWidth: number): number {
  if (!isSplitWidth(viewportWidth)) return 0
  const raw = Math.round(viewportWidth * 0.32)
  return Math.min(SPLIT_LIST_MAX_PX, Math.max(SPLIT_LIST_MIN_PX, raw || SPLIT_LIST_WIDTH_PX))
}

function normalizePath(path: string): string {
  const trimmed = (path || '').split('?')[0]!.split('#')[0]!.replace(/\/+$/, '')
  return trimmed || '/'
}

/** Jobs, Quotes, or Customers list/detail. New, edit, and present stay full screen. */
export function splitKindForPath(path: string): SplitKind | null {
  const p = normalizePath(path)
  if (p === '/jobs' || /^\/jobs\/(?!new$)[^/]+$/.test(p)) return 'jobs'
  if (p === '/quotes' || /^\/q\/[^/]+$/.test(p)) return 'quotes'
  if (p === '/customers' || /^\/customers\/[^/]+$/.test(p)) return 'customers'
  return null
}

export function splitPaneForPath(path: string): SplitPane | null {
  const p = normalizePath(path)
  const kind = splitKindForPath(p)
  if (!kind) return null
  if (p === '/jobs' || p === '/quotes' || p === '/customers') return 'list'
  return 'detail'
}

export function splitListPath(kind: SplitKind): string {
  return kind === 'quotes' ? '/quotes' : `/${kind}`
}

export function splitDetailPath(kind: SplitKind, id: string): string {
  if (kind === 'quotes') return `/q/${id}`
  return `/${kind}/${id}`
}

/** Record id on a detail URL, or empty on the list route. */
export function splitSelectedId(path: string): string {
  const p = normalizePath(path)
  const kind = splitKindForPath(p)
  if (!kind || splitPaneForPath(p) !== 'detail') return ''
  if (kind === 'quotes') return p.slice('/q/'.length)
  const prefix = `/${kind}/`
  return p.startsWith(prefix) ? p.slice(prefix.length) : ''
}

export function rowIsSelected(id: string, selectedId: string): boolean {
  return !!id && !!selectedId && id === selectedId
}

/** First id in the currently visible list, or empty when the list has no rows. */
export function firstVisibleId(ids: readonly string[]): string {
  return ids.find((id) => !!id) ?? ''
}

/**
 * Empty prompt on a wide list route. Auto-select is intentionally unused:
 * rewriting /jobs to /jobs/:id would fight Back and deep links.
 */
export function showSplitEmptyPrompt(path: string, width: number): boolean {
  return isSplitWidth(width) && splitPaneForPath(path) === 'list'
}

export function splitViewActive(path: string, width: number): boolean {
  return isSplitWidth(width) && splitKindForPath(path) !== null
}

/** Skip the list↔detail fade while the split shell is showing both panes. */
export function skipSplitPageTransition(fromPath: string, toPath: string, width: number): boolean {
  if (!isSplitWidth(width)) return false
  const from = splitKindForPath(fromPath)
  const to = splitKindForPath(toPath)
  return !!from && from === to
}
