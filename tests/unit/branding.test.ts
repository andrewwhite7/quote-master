import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('SquatchFlow app branding', () => {
  it('uses SquatchFlow for the PWA and iOS home-screen names', () => {
    const manifest = JSON.parse(read('../../public/manifest.webmanifest'))
    const config = read('../../nuxt.config.ts')

    expect(manifest.name).toBe('SquatchFlow')
    expect(manifest.short_name).toBe('SquatchFlow')
    expect(config).toContain("{ name: 'apple-mobile-web-app-title', content: 'SquatchFlow' }")
  })

  it('uses SquatchFlow in user-facing app copy', () => {
    for (const [path, expected] of [
      ['../../README.md', 'SquatchFlow'],
      ['../../app/pages/login.vue', '<h1>SquatchFlow</h1>'],
      ['../../app/pages/team.vue', "title: 'SquatchFlow'"],
      ['../../app/composables/useStore.ts', 'Not a SquatchFlow backup file'],
    ]) {
      expect(read(path)).toContain(expected)
      expect(read(path)).not.toContain('Quote Master')
    }
  })
})
