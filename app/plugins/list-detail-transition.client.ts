import { listDetailPageTransition, prefersReducedMotion } from '~/utils/motion'
import { skipSplitPageTransition } from '~/utils/splitView'

// Subtle list↔detail page transition. Off under reduced motion, and never
// applied to tab switches. Nuxt still restores scroll after the transition,
// and NuxtPage keeps its :page-key. Wide split view skips the fade so the
// list pane does not blank while the detail route changes.
export default defineNuxtPlugin(() => {
  const router = useRouter()
  router.beforeEach((to, from) => {
    const width = import.meta.client ? window.innerWidth : 0
    to.meta.pageTransition = skipSplitPageTransition(from.path, to.path, width)
      ? false
      : listDetailPageTransition(from.path, to.path, prefersReducedMotion())
  })
})
