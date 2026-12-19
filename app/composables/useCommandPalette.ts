// Shared open state so the Today search field and the app-wide ⌘K shortcut
// open the same command palette.
const open = ref(false)

export function useCommandPalette() {
  function show() { open.value = true }
  function hide() { open.value = false }
  function toggle() { open.value = !open.value }
  return { open, show, hide, toggle }
}
