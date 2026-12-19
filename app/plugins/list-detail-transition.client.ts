import { listDetailPageTransition, prefersReducedMotion } from '~/utils/motion'

// Subtle list↔detail page transition. Off under reduced motion, and never
// applied to tab switches. Nuxt still restores scroll after the transition,
// and NuxtPage keeps its :page-key.
export default defineNuxtPlugin(() => {
  const router = useRouter()
  router.beforeEach((to, from) => {
    to.meta.pageTransition = listDetailPageTransition(from.path, to.path, prefersReducedMotion())
  })
})
