import { readFileSync } from 'node:fs'
import { Window } from 'happy-dom'
import { useHead } from '@unhead/vue'
import { createHead } from '@unhead/vue/client'
import { computed, effectScope, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { THEME_COLOR_DARK, THEME_COLOR_LIGHT, statusBarStyleFor, themeColorFor } from '../../app/utils/themeColor'

describe('themeColorFor', () => {
  it('matches the dark canvas in dark mode', () => {
    expect(themeColorFor('dark')).toBe(THEME_COLOR_DARK)
    expect(THEME_COLOR_DARK).toBe('#0b1120')
  })
  it('matches the light canvas otherwise', () => {
    expect(themeColorFor('light')).toBe(THEME_COLOR_LIGHT)
    expect(THEME_COLOR_LIGHT).toBe('#e8eef4')
  })
  it('uses dark status-bar glyphs on the light canvas and light glyphs on dark', () => {
    expect(statusBarStyleFor('light')).toBe('default')
    expect(statusBarStyleFor('dark')).toBe('black-translucent')
  })
})

// Reproduces the SPA shell (keyless meta already in <head>), Nuxt's app.head
// push, and themeColor.client.ts. A custom `key` makes Unhead 3.5.4 keep both.
describe('theme-color meta', () => {
  const windows: Window[] = []

  afterEach(async () => {
    await Promise.all(windows.splice(0).map(w => w.happyDOM.close()))
  })

  async function render(mode: 'light' | 'dark') {
    const window = new Window()
    windows.push(window)
    const document = window.document
    document.head.innerHTML = `<meta name="theme-color" content="${THEME_COLOR_LIGHT}">`
    const head = createHead({ document })
    head.push({ meta: [{ name: 'theme-color', content: THEME_COLOR_LIGHT }] })
    const colorMode = ref(mode)
    const scope = effectScope()
    scope.run(() => {
      useHead({
        meta: [{ name: 'theme-color', content: computed(() => themeColorFor(colorMode.value)) }],
      }, { head })
    })
    return { document, colorMode, scope }
  }

  async function themeTags(document: Document, content: string) {
    await vi.waitFor(() => {
      const tags = document.querySelectorAll('meta[name="theme-color"]')
      expect(tags.length).toBe(1)
      expect(tags[0]?.getAttribute('content')).toBe(content)
    })
    return document.querySelectorAll('meta[name="theme-color"]')
  }

  it('renders a single tag that follows dark and light mode', async () => {
    const { document, colorMode, scope } = await render('dark')
    let tags = await themeTags(document, '#0b1120')
    expect(tags).toHaveLength(1)

    colorMode.value = 'light'
    tags = await themeTags(document, '#e8eef4')
    expect(tags).toHaveLength(1)

    colorMode.value = 'dark'
    tags = await themeTags(document, THEME_COLOR_DARK)
    expect(tags).toHaveLength(1)
    scope.stop()
  })

  it('does not give the client tag a custom dedupe key', () => {
    const plugin = readFileSync(new URL('../../app/plugins/themeColor.client.ts', import.meta.url), 'utf8')
    expect(plugin).not.toMatch(/\{\s*key\s*:/)
    expect(plugin).not.toMatch(/^\s*key\s*:/m)
    const config = readFileSync(new URL('../../nuxt.config.ts', import.meta.url), 'utf8')
    expect(config).toContain("{ name: 'theme-color', content: '#e8eef4' }")
    expect(config).toContain("{ name: 'apple-mobile-web-app-status-bar-style', content: 'default' }")
  })
})

