// Applies the active brand swatch to Nuxt UI's `primary` color (and, through
// tokens.css, to the older screens' primary). The company's choice is saved in
// its settings (Settings › Brand) and applied by the store; see utils/brand.ts.
import { activeBrand, applyBrand, brandCss } from '~/utils/brand'

export default defineNuxtPlugin(() => {
  useHead({ style: [{ key: 'brand', innerHTML: computed(() => brandCss(activeBrand.value)) }] })
  return { provide: { setBrand: applyBrand } }
})
