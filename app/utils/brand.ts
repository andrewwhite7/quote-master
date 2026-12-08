// Company brand colors: the only colors a company can pick (Settings › Brand).
//
// There is no free color picker on purpose. Each swatch is a full Tailwind
// 50–950 scale (a built-in one, or navy/evergreen in assets/css/ui.css), plus
// the shade used for buttons in light and dark mode. tests/brand.test.ts checks
// every swatch for WCAG AA contrast, so a new one can't be added unless it
// keeps buttons, links and badges readable in both modes.
//
// Rules the test enforces (AA = 4.5:1):
// - light mode: white text on the light shade; the light shade as text on white
// - dark mode: slate-950 text on the dark shade; the dark shade as text on slate-900
// - soft tints: shade 800 text on shade 100 (light), shade 300 text on shade 950 (dark)

import { ref } from 'vue'

export type BrandKey = 'navy' | 'blue' | 'sky' | 'teal' | 'green' | 'red' | 'orange' | 'violet' | 'charcoal' | 'evergreen'

export interface BrandSwatch {
  key: BrandKey
  label: string
  /** Tailwind color scale behind it (built-in, or defined in ui.css). */
  scale: string
  /** Shade for buttons and links in light mode (white text on it). */
  light: number
  /** Shade for buttons and links in dark mode (dark text on it). */
  dark: number
}

export const BRAND_SWATCHES: BrandSwatch[] = [
  { key: 'navy', label: 'Navy', scale: 'navy', light: 900, dark: 400 },
  { key: 'blue', label: 'Blue', scale: 'blue', light: 600, dark: 400 },
  { key: 'sky', label: 'Sky', scale: 'sky', light: 700, dark: 400 },
  { key: 'teal', label: 'Teal', scale: 'teal', light: 700, dark: 400 },
  { key: 'green', label: 'Green', scale: 'emerald', light: 700, dark: 400 },
  { key: 'red', label: 'Red', scale: 'red', light: 600, dark: 400 },
  { key: 'orange', label: 'Orange', scale: 'orange', light: 700, dark: 400 },
  { key: 'violet', label: 'Violet', scale: 'violet', light: 600, dark: 400 },
  { key: 'charcoal', label: 'Charcoal', scale: 'slate', light: 800, dark: 300 },
  { key: 'evergreen', label: 'Evergreen', scale: 'evergreen', light: 800, dark: 400 },
]

/** True Safe's color, and the default for a company that hasn't picked one. */
export const DEFAULT_BRAND: BrandKey = 'navy'
/** SquatchFlow's own brand: login, sign-up, "Powered by" marks. */
export const SQUATCHFLOW_BRAND: BrandKey = 'evergreen'

export const brandSwatch = (key: string | null | undefined): BrandSwatch =>
  BRAND_SWATCHES.find((s) => s.key === key) ?? BRAND_SWATCHES.find((s) => s.key === DEFAULT_BRAND)!

/**
 * CSS that points Nuxt UI's `primary` at a swatch: the full scale, plus the
 * button shade per mode (Nuxt UI's default 500/400 fails contrast on most).
 */
export function brandCss(key: string | null | undefined): string {
  const s = brandSwatch(key)
  const shades = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950]
  const scale = shades.map((n) => `--ui-color-primary-${n}:var(--color-${s.scale}-${n});`).join('')
  // html:root / html.dark outrank Nuxt UI's own :root / .dark rules, whatever order the styles load in.
  // Links and text buttons ("All jobs ›", "Edit") follow the brand too, as
  // --brand-link* (tokens.css: the secondary role). Navy keeps True Safe's
  // blue links, so nothing changes for the default brand.
  const p = (n: number) => `var(--ui-color-primary-${n})`
  const link = (main: number, soft: number, onSoft: number) => s.key === DEFAULT_BRAND ? ''
    : `--brand-link:${p(main)};--brand-link-soft:${p(soft)};--brand-link-on-soft:${p(onSoft)};`
  // --brand-band is the light-mode brand color. It does not flip in dark mode:
  // customer headers stay the brand anchor, and #7ba2cf stays the accent.
  const band = `--brand-band:${p(s.light)};`
  return `html:root{${scale}--ui-primary:${p(s.light)};${band}${link(s.light, 100, 800)}}`
    + `html.dark,html .dark{--ui-primary:${p(s.dark)};${link(s.dark, 950, 300)}}`
    + `html .light{--ui-primary:${p(s.light)};${band}${link(s.light, 100, 800)}}`
}

/**
 * The brand shown right now. The signed-in company's choice (set from the
 * store when it opens or syncs); navy when signed out. plugins/brand.client.ts
 * turns it into CSS.
 */
export const activeBrand = ref<BrandKey>(DEFAULT_BRAND)
export const applyBrand = (key: string | null | undefined) => { activeBrand.value = brandSwatch(key).key }
