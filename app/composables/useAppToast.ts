// The app's toast ("Quote deleted · Undo"), drawn by Nuxt UI's toaster.
// One at a time: a new one replaces the last. A toast with an action (Undo)
// stays 10s: 6s was gone before a person had read it and reached for it (QA). It survives navigation,
// so Undo still shows after leaving the quote screen; a toast whose Undo needs the
// open editor must dismiss itself when that editor goes away. The toaster sits above the
// tab bar, the quote editor's action bar, or the money bar, and above the sync chip (app.vue).
let current: string | number | undefined

export function useAppToast() {
  const toast = useToast()
  function show(text: string, action?: { label: string, run: () => void }, ms = action ? 10_000 : 2400) {
    if (current !== undefined) toast.remove(current)
    const id = toast.add({
      title: text,
      duration: ms,
      // A toast that never times out (ms 0) needs a way to dismiss it. 44px tap target.
      close: ms === 0 ? { class: 'min-h-11 min-w-11' } : false,
      progress: false,
      class: 'app-toast',
      // Announced right away by screen readers for user-action toasts.
      type: 'foreground',
      // Tap target: 48px tall and wide enough for a thumb (44px minimum).
      actions: action ? [{ label: action.label, color: 'primary', variant: 'soft', size: 'lg', class: 'min-h-12 min-w-20 justify-center px-4', onClick: () => action.run() }] : undefined,
    }).id
    current = id
    return id
  }
  // Drop a toast, but only if it is still the one showing: a newer toast must
  // not be removed by an old owner (e.g. an editor unmounting).
  function dismiss(id: string | number | undefined) {
    if (id === undefined || id !== current) return
    toast.remove(id)
    current = undefined
  }
  return { show, dismiss }
}
