// The app's toast ("Quote deleted · Undo"), drawn by Nuxt UI's toaster.
// One at a time: a new one replaces the last, except a plain success toast
// waits while a timed error or offline notice is still up. Action (Undo)
// toasts never wait: they show immediately so an editor can dismiss its own
// id on unmount. Sticky notices (ms 0) are not held either. Queued plain
// toasts get their own id; dismiss(that id) drops the queue entry and leaves
// the showing toast alone. Action toasts stay 5s. Errors and offline/sync
// notices stay about 6s and have a close button. Sticky notices stay until
// dismissed. Toasts sit at the top, below the top bar, so they do not cover
// bottom action rows such as the invoice deposit Remove button.
// Reka UI's own timer pauses on hover/focus and touch screens never send the
// pointerleave that resumes it, so the toast could stay forever on iPhone. We run our own
// timer per toast as well.
export const ACTION_TOAST_MS = 5_000
export const PLAIN_TOAST_MS = 2_400
export const ERROR_TOAST_MS = 6_000

export type ToastKind = 'success' | 'error' | 'notice'
export type ToastAction = { label: string, run: () => void }
export type ToastOpts = { kind?: ToastKind, ms?: number }

const NOTICE_RE = /offline|uploads when there's signal|uploading now|storage is full|keep the app open|check sync|when the job has synced/i
const ERROR_RE = /couldn['’]t|could not|failed|not saved|try again|missing|add at least|add a customer|add them|pick the|pick a date|unable|unavailable|went wrong|problem|not sent|only schedule|assign this job/i

export function inferToastKind(text: string): ToastKind {
  if (NOTICE_RE.test(text)) return 'notice'
  if (ERROR_RE.test(text)) return 'error'
  return 'success'
}

function isHoldKind(kind: ToastKind) {
  return kind === 'error' || kind === 'notice'
}

let current: string | number | undefined
let currentKind: ToastKind = 'success'
let currentMs = 0
let timer: ReturnType<typeof setTimeout> | undefined
let queuedSeq = 0
let queued: { id: string, text: string, ms: number, kind: ToastKind } | undefined

function clearTimer() {
  if (timer !== undefined) clearTimeout(timer)
  timer = undefined
}

function isAction(value: ToastAction | ToastOpts | undefined): value is ToastAction {
  return !!value && typeof (value as ToastAction).run === 'function'
}

export function useAppToast() {
  const toast = useToast()

  function present(text: string, action: ToastAction | undefined, ms: number, kind: ToastKind) {
    clearTimer()
    if (current !== undefined) toast.remove(current)
    let id: string | number | undefined
    let acted = false
    const close = () => {
      clearTimer()
      if (id !== undefined) toast.remove(id)
      if (current === id) {
        current = undefined
        currentKind = 'success'
        currentMs = 0
        const next = queued
        queued = undefined
        if (next) present(next.text, undefined, next.ms, next.kind)
      }
    }
    const hold = isHoldKind(kind) || ms === 0
    // Nuxt loads UToast asynchronously. Restart the touch fallback when
    // it mounts so loading time does not consume the visible duration.
    const mountHooks = {
      onVnodeMounted() {
        if (current !== id || ms <= 0) return
        clearTimer()
        timer = setTimeout(close, ms)
      },
    }
    id = toast.add({
      ...mountHooks,
      title: text,
      duration: ms,
      // Action toasts, errors, notices, and toasts that never time out get a close button. 44px tap target.
      close: action || hold ? { class: 'min-h-11 min-w-11' } : false,
      progress: false,
      class: 'app-toast',
      type: 'foreground',
      actions: action ? [{ label: action.label, color: 'primary', variant: 'soft', size: 'lg', class: 'min-h-12 min-w-20 justify-center px-4', onClick: () => {
        if (acted) return
        acted = true
        close()
        action.run()
      } }] : undefined,
    }).id
    current = id
    currentKind = kind
    currentMs = ms
    if (ms > 0) timer = setTimeout(close, ms)
    return id
  }

  function show(text: string, action?: ToastAction | ToastOpts, ms?: number) {
    const opts = action && !isAction(action) ? action : undefined
    const act = isAction(action) ? action : undefined
    const kind = opts?.kind ?? inferToastKind(text)
    const duration = ms ?? opts?.ms ?? (act ? ACTION_TOAST_MS : kind === 'success' ? PLAIN_TOAST_MS : ERROR_TOAST_MS)
    // Undo toasts always show now, so the editor that owns them can dismiss
    // that id. Sticky notices (ms 0) are not held either.
    const holdSuccess = !act && kind === 'success' && current !== undefined && isHoldKind(currentKind) && currentMs !== 0
    if (holdSuccess) {
      const id = `queued-${++queuedSeq}`
      queued = { id, text, ms: duration, kind }
      return id
    }
    queued = undefined
    return present(text, act, duration, kind)
  }

  // Drop a toast, but only if it is still the one showing: a newer toast must
  // not be removed by an old owner (e.g. an editor unmounting).
  function dismiss(id: string | number | undefined) {
    if (id === undefined) return
    if (queued?.id === id) {
      queued = undefined
      return
    }
    if (id !== current) return
    clearTimer()
    toast.remove(id)
    current = undefined
    currentKind = 'success'
    currentMs = 0
    const next = queued
    queued = undefined
    if (next) present(next.text, undefined, next.ms, next.kind)
  }

  return { show, dismiss }
}

/** Drop any showing or queued toast. Used between unit tests. */
export function resetAppToast() {
  queued = undefined
  clearTimer()
  current = undefined
  currentKind = 'success'
  currentMs = 0
}
