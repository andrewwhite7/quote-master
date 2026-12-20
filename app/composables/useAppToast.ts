// The app's toast ("Quote deleted · Undo"), drawn by Nuxt UI's toaster.
// One at a time: a new one replaces the last. A toast with an action (Undo)
// stays 5s and has a close button, so it can be dismissed at once. It survives navigation,
// so Undo still shows after leaving the quote screen; a toast whose Undo needs the
// open editor must dismiss itself when that editor goes away. The toaster sits above the
// tab bar, the quote editor's action bar, or the money bar, and above the sync chip (app.vue).
// Reka UI's own timer pauses on hover/focus and touch screens never send the
// pointerleave that resumes it, so the toast could stay forever on iPhone. We run our own
// timer per toast as well.
export const ACTION_TOAST_MS = 5_000
export const PLAIN_TOAST_MS = 2_400

let current: string | number | undefined
let timer: ReturnType<typeof setTimeout> | undefined

function clearTimer() {
  if (timer !== undefined) clearTimeout(timer)
  timer = undefined
}

export function useAppToast() {
  const toast = useToast()
  function show(text: string, action?: { label: string, run: () => void }, ms = action ? ACTION_TOAST_MS : PLAIN_TOAST_MS) {
    clearTimer()
    if (current !== undefined) toast.remove(current)
    let id: string | number | undefined
    let acted = false
    const close = () => {
      clearTimer()
      if (id !== undefined) toast.remove(id)
      if (current === id) current = undefined
    }
    id = toast.add({
      title: text,
      duration: ms,
      // Action toasts and toasts that never time out (ms 0) get a close button. 44px tap target.
      close: action || ms === 0 ? { class: 'min-h-11 min-w-11' } : false,
      progress: false,
      class: 'app-toast',
      // Announced right away by screen readers for user-action toasts.
      type: 'foreground',
      // Tap target: 48px tall and wide enough for a thumb (44px minimum).
      // Undo dismisses the toast first and runs the action once.
      actions: action ? [{ label: action.label, color: 'primary', variant: 'soft', size: 'lg', class: 'min-h-12 min-w-20 justify-center px-4', onClick: () => {
        if (acted) return
        acted = true
        close()
        action.run()
      } }] : undefined,
    }).id
    current = id
    if (ms > 0) timer = setTimeout(close, ms)
    return id
  }
  // Drop a toast, but only if it is still the one showing: a newer toast must
  // not be removed by an old owner (e.g. an editor unmounting).
  function dismiss(id: string | number | undefined) {
    if (id === undefined || id !== current) return
    clearTimer()
    toast.remove(id)
    current = undefined
  }
  return { show, dismiss }
}
