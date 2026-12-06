// Nuxt UI semantic colors (docs/DESIGN-SYSTEM.md 4.1). `primary` is the
// company brand: plugins/brand.client.ts points it at the company's swatch
// (app/utils/brand.ts). Status colors are the same for every company.
export default defineAppConfig({
  ui: {
    colors: {
      primary: 'navy',
      secondary: 'blue',
      success: 'emerald',
      info: 'blue',
      warning: 'amber',
      error: 'red',
      neutral: 'slate',
    },
  },
})
