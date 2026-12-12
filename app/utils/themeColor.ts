// Value for <meta name="theme-color"> so iOS safe areas and overscroll match
// the active theme. Dark matches --bg in dark mode; light keeps the brand navy.
export const THEME_COLOR_LIGHT = '#1B3A5C'
export const THEME_COLOR_DARK = '#0a101e'

export function themeColorFor(mode: string): string {
  return mode === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT
}
