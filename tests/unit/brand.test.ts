// Every company brand swatch must stay readable (WCAG AA, 4.5:1) in light and
// dark mode. Colors come from the real sources: Tailwind's theme.css for the
// built-in scales and app/assets/css/ui.css for navy/evergreen.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'
import { BRAND_SWATCHES, brandCss, brandSwatch } from '../../app/utils/brand'

const require = createRequire(import.meta.url)
const tailwind = readFileSync(require.resolve('tailwindcss/theme.css'), 'utf8')
const ours = readFileSync(new URL('../../app/assets/css/ui.css', import.meta.url), 'utf8')

type RGB = [number, number, number] // linear sRGB, 0–1
const clamp = (v: number) => Math.min(1, Math.max(0, v))
function fromOklch(L: number, C: number, H: number): RGB {
  const a = C * Math.cos((H * Math.PI) / 180), b = C * Math.sin((H * Math.PI) / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3
  return [
    clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    clamp(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
  ]
}
function fromHex(hex: string): RGB {
  const dec = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return [1, 3, 5].map((i) => dec(parseInt(hex.slice(i, i + 2), 16) / 255)) as RGB
}
function color(scale: string, shade: number): RGB {
  const name = `--color-${scale}-${shade}:`
  const hex = ours.match(new RegExp(`${name}\\s*(#[0-9a-f]{6})`, 'i'))
  if (hex) return fromHex(hex[1]!)
  const ok = tailwind.match(new RegExp(`${name}\\s*oklch\\(([\\d.]+)%\\s+([\\d.]+)\\s+([\\d.]+)\\)`))
  if (!ok) throw new Error(`No color ${scale}-${shade}`)
  return fromOklch(Number(ok[1]) / 100, Number(ok[2]), Number(ok[3]))
}
const lum = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b
const contrast = (x: RGB, y: RGB) => { const [a, b] = [lum(x), lum(y)].sort((p, q) => q - p); return (a! + 0.05) / (b! + 0.05) }
const WHITE: RGB = [1, 1, 1]
const enc = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)
const dec = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
/** `fg` at 10% over `base`, blended the way a browser does (in gamma-encoded sRGB). */
const tint = (fg: RGB, base: RGB): RGB => fg.map((v, i) => dec(0.1 * enc(v) + 0.9 * enc(base[i]!))) as RGB
const AA = 4.5

describe('brand swatches', () => {
  it('has unique keys and the scales they name exist', () => {
    expect(new Set(BRAND_SWATCHES.map((s) => s.key)).size).toBe(BRAND_SWATCHES.length)
    for (const s of BRAND_SWATCHES) for (const n of [50, 100, 300, 400, 500, 800, 900, 950]) expect(() => color(s.scale, n)).not.toThrow()
  })

  it('navy-900 is exactly True Safe’s #1B3A5C', () => {
    expect(ours).toMatch(/--color-navy-900:\s*#1b3a5c/i)
  })

  it('default navy links stay AA on the light canvas', () => {
    const tokens = readFileSync(new URL('../../app/assets/tokens.css', import.meta.url), 'utf8')
    const link = tokens.match(/--brand-link,\s*(#[0-9a-f]{6})/i)?.[1]
    const canvas = tokens.match(/--sf-canvas:\s*(#[0-9a-f]{6})/i)?.[1]
    expect(link).toBeTruthy()
    expect(canvas).toBeTruthy()
    expect(contrast(fromHex(link!), fromHex(canvas!))).toBeGreaterThanOrEqual(AA)
    expect(contrast(fromHex(link!), WHITE)).toBeGreaterThanOrEqual(AA)
  })

  for (const s of BRAND_SWATCHES) {
    describe(s.label, () => {
      const slate900 = color('slate', 900), slate950 = color('slate', 950)
      it('light mode: white text on buttons, and as link text on white', () => {
        expect(contrast(color(s.scale, s.light), WHITE)).toBeGreaterThanOrEqual(AA)
      })
      it('dark mode: dark text on buttons, and as link text on the dark background', () => {
        expect(contrast(color(s.scale, s.dark), slate950)).toBeGreaterThanOrEqual(AA)
        expect(contrast(color(s.scale, s.dark), slate900)).toBeGreaterThanOrEqual(AA)
      })
      it('soft tints (badges, selected tab) are readable in both modes', () => {
        expect(contrast(color(s.scale, 800), color(s.scale, 100))).toBeGreaterThanOrEqual(AA)
        expect(contrast(color(s.scale, 300), color(s.scale, 950))).toBeGreaterThanOrEqual(AA)
      })
    })
  }
})

describe('status colors (same for every company)', () => {
  // app.config.ts aliases → scales; ui.css sets the text shade per mode.
  const STATUS = { success: 'emerald', info: 'blue', warning: 'amber', error: 'red' }
  for (const [role, scale] of Object.entries(STATUS)) {
    it(`${role}: badge text readable in light and dark`, () => {
      expect(ours).toMatch(new RegExp(`--ui-${role}: var\\(--ui-color-${role}-800\\)`))
      expect(ours).toMatch(new RegExp(`--ui-${role}: var\\(--ui-color-${role}-300\\)`))
      // Light: 800 on white, on the subtle tint (the text color at 10%) over a
      // white card, and over the gray page (#f5f7fa). Issue #149.
      const text = color(scale, 800)
      expect(contrast(text, WHITE)).toBeGreaterThanOrEqual(AA)
      for (const base of [WHITE, fromHex('#f5f7fa')]) expect(contrast(text, tint(text, base))).toBeGreaterThanOrEqual(AA)
      // Dark: 300 on the lifted card (#1a2540); badges have no tint in dark mode.
      expect(contrast(color(scale, 300), fromHex('#1a2540'))).toBeGreaterThanOrEqual(AA)
    })
  }
})

describe('legacy status chips', () => {
  it('--info (Sent, Scheduled) is at least 4.5:1 on --info-soft in light mode', () => {
    const tokens = readFileSync(new URL('../../app/assets/tokens.css', import.meta.url), 'utf8')
    const hex = (name: string) => tokens.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i'))![1]!
    expect(contrast(fromHex(hex('info')), fromHex(hex('info-soft')))).toBeGreaterThanOrEqual(AA)
  })
})

describe('brandCss', () => {
  it('points primary at the swatch, with its own button shade per mode', () => {
    const css = brandCss('orange')
    expect(css).toContain('--ui-color-primary-500:var(--color-orange-500)')
    expect(css).toContain('--ui-primary:var(--ui-color-primary-700)')
    expect(css).toMatch(/\.dark\{--ui-primary:var\(--ui-color-primary-400\)/)
  })
  it('links follow the brand, except navy, which keeps True Safe’s blue links', () => {
    expect(brandCss('orange')).toContain('--brand-link:var(--ui-color-primary-700)')
    expect(brandCss('orange')).toMatch(/\.dark\{--ui-primary:[^}]*--brand-link:var\(--ui-color-primary-400\)/)
    expect(brandCss('navy')).not.toContain('--brand-link')
  })
  it('keeps the brand band on the light shade in dark mode', () => {
    const css = brandCss('navy')
    expect(css).toContain('html:root{--ui-color-primary-50:var(--color-navy-50);')
    expect(css).toMatch(/html:root\{[^}]*--brand-band:var\(--ui-color-primary-900\)/)
    expect(css).not.toMatch(/html\.dark[^}]*--brand-band/)
    expect(brandCss('orange')).toMatch(/--brand-band:var\(--ui-color-primary-700\)/)
  })
  it('falls back to navy for an unknown or missing choice', () => {
    expect(brandSwatch('neon').key).toBe('navy')
    expect(brandSwatch(null).key).toBe('navy')
  })
})
