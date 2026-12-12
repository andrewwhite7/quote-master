import { describe, expect, it } from 'vitest'
import { THEME_COLOR_DARK, THEME_COLOR_LIGHT, themeColorFor } from '../../app/utils/themeColor'

describe('themeColorFor', () => {
  it('matches the dark background in dark mode', () => {
    expect(themeColorFor('dark')).toBe(THEME_COLOR_DARK)
    expect(THEME_COLOR_DARK).toBe('#0a101e')
  })
  it('keeps brand navy otherwise', () => {
    expect(themeColorFor('light')).toBe(THEME_COLOR_LIGHT)
  })
})
