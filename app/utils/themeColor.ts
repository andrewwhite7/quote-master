// Value for <meta name="theme-color"> so iOS safe areas and overscroll match
// the active theme. Light uses the page canvas so the status bar sits on the
// same surface as the Today header; dark matches --sf-canvas.
export const THEME_COLOR_LIGHT = '#e8eef4'
export const THEME_COLOR_DARK = '#0b1120'

export function themeColorFor(mode: string): string {
  return mode === 'dark' ? THEME_COLOR_DARK : THEME_COLOR_LIGHT
}

/** iOS PWA status-bar text: dark glyphs on the light canvas, light glyphs on dark. */
export function statusBarStyleFor(mode: string): 'default' | 'black-translucent' {
  return mode === 'dark' ? 'black-translucent' : 'default'
}

