import { themeColorFor } from '~/utils/themeColor'

// Keeps <meta name="theme-color"> in step with the resolved color mode.
export default defineNuxtPlugin(() => {
  const colorMode = useColorMode()
  useHead({ meta: [{ key: 'theme-color', name: 'theme-color', content: computed(() => themeColorFor(colorMode.value)) }] })
})
