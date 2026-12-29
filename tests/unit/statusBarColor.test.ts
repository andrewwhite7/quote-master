import { readFileSync } from 'node:fs'
import { effectScope, nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'
import { watchStatusBarBackground } from '../../app/utils/statusBarColor'
import { THEME_COLOR_DARK, THEME_COLOR_LIGHT } from '../../app/utils/themeColor'

describe('watchStatusBarBackground', () => {
  it('uses theme-color and updates when color mode changes', async () => {
    const mode = ref('light')
    const colors: string[] = []
    const scope = effectScope()
    scope.run(() => watchStatusBarBackground(() => mode.value, color => colors.push(color)))
    expect(colors).toEqual([THEME_COLOR_LIGHT])

    mode.value = 'dark'
    await nextTick()
    expect(colors).toEqual([THEME_COLOR_LIGHT, THEME_COLOR_DARK])
    expect(THEME_COLOR_DARK).toBe('#0b1120')

    mode.value = 'light'
    await nextTick()
    expect(colors).toEqual([THEME_COLOR_LIGHT, THEME_COLOR_DARK, THEME_COLOR_LIGHT])
    scope.stop()
  })

  it('is what the native status bar plugin applies', () => {
    const plugin = readFileSync(new URL('../../app/plugins/statusBar.client.ts', import.meta.url), 'utf8')
    expect(plugin).toContain('watchStatusBarBackground')
    expect(plugin).toContain('Style.Light')
    expect(plugin).toContain('Style.Dark')
    expect(plugin).not.toMatch(/setBackgroundColor\(\{\s*color:\s*['"]#/)
    expect(plugin).not.toMatch(/setStyle\(\{\s*style:\s*Style\.Dark\s*\}\)/)
  })
})
