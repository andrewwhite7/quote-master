import { SPLIT_MIN_WIDTH, isSplitWidth, splitKindForPath, splitListWidth, splitPaneForPath, splitSelectedId, splitViewActive } from '~/utils/splitView'

/** Viewport width for the 1024px split. ssr is off, so the first client read is real. */
export function useSplitView() {
  const route = useRoute()
  const width = ref(import.meta.client ? window.innerWidth : 0)

  function read() {
    if (!import.meta.client) return
    width.value = window.innerWidth
  }

  onMounted(() => {
    read()
    window.addEventListener('resize', read)
  })
  onUnmounted(() => {
    if (import.meta.client) window.removeEventListener('resize', read)
  })

  const wide = computed(() => isSplitWidth(width.value))
  const kind = computed(() => splitKindForPath(route.path))
  const pane = computed(() => splitPaneForPath(route.path))
  const selectedId = computed(() => splitSelectedId(route.path))
  const active = computed(() => splitViewActive(route.path, width.value))
  const listWidth = computed(() => splitListWidth(width.value))

  return { width, wide, kind, pane, selectedId, active, listWidth, minWidth: SPLIT_MIN_WIDTH }
}
