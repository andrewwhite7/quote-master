// Applies the company's brand swatch to Nuxt UI's `primary` color.
// Phase 0: always True Safe's navy. Phase 1 reads the company's saved choice
// (Settings › Brand) and calls setBrand() when it changes.
import { brandCss, DEFAULT_BRAND, type BrandKey } from '~/utils/brand'

export default defineNuxtPlugin(() => {
  const brand = useState<BrandKey>('brand', () => DEFAULT_BRAND)
  useHead({ style: [{ key: 'brand', innerHTML: computed(() => brandCss(brand.value)) }] })
  return { provide: { setBrand: (key: BrandKey) => { brand.value = key } } }
})
