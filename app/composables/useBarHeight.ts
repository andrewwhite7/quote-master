import type { Ref } from 'vue'

/**
 * Publishes a fixed bar's real height (safe area included) as a CSS variable
 * on <html>, so pages can leave exactly that much room under their content
 * and nothing ends up hidden behind the bar. 0px when the bar is hidden
 * (e.g. the tab bar on iPad landscape) or gone.
 * `--actionbar-h` is written by both MoneyBar and the quote Send/Present bar, which must never share a screen.
 */
export function useBarHeight(el: Ref<HTMLElement | null | undefined>, name: string) {
  const set = (px: number) => document.documentElement.style.setProperty(name, `${px}px`)
  let ro: ResizeObserver | undefined
  watch(el, (node) => {
    ro?.disconnect()
    if (!node) return set(0)
    ro = new ResizeObserver(() => set(node.offsetHeight))
    // border-box: safe-area inset changes are padding-only and don't resize the content box (issue #43).
    ro.observe(node, { box: 'border-box' })
    set(node.offsetHeight)
  }, { immediate: true, flush: 'post' })
  onBeforeUnmount(() => {
    ro?.disconnect()
    set(0)
  })
}
