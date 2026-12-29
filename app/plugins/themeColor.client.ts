import { statusBarStyleFor, themeColorFor } from '~/utils/themeColor'

// One <meta name="theme-color">, kept in step with the resolved color mode.
// Leave this tag unkeyed. Unhead 3.5.4 tracks a custom dedupe key separately
// from the keyless tag in nuxt.config.ts, so both would render and iOS would
// keep the first. Status-bar style follows the same mode: light canvas needs
// dark time/battery glyphs, dark canvas needs light glyphs.
export default defineNuxtPlugin(() => {
  const colorMode = useColorMode()
  useHead({
    meta: [
      { name: 'theme-color', content: computed(() => themeColorFor(colorMode.value)) },
      { name: 'apple-mobile-web-app-status-bar-style', content: computed(() => statusBarStyleFor(colorMode.value)) },
    ],
  })
})
