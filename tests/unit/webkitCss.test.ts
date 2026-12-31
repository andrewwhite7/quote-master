import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = readFileSync(new URL('../../app/assets/main.css', import.meta.url), 'utf8')

describe('WebKit / iPhone shell CSS (#70)', () => {
  it('keeps scrolled-into-view rows above the tab bar', () => {
    expect(css).toMatch(/scroll-padding-bottom:\s*calc\(max\(var\(--tabbar-h, 0px\), var\(--safe-bottom\) \+ var\(--tabbar\)\)/)
  })

  it('hides the Vercel preview launcher at every width (#593)', () => {
    expect(css).toContain('vercel-live-feedback { display: none !important; }')
    expect(css).not.toMatch(/@media \(width < 768px\) \{\s*vercel-live-feedback/)
  })

  it('hides focus outlines on split-view page wrappers', () => {
    expect(css).toContain('.shell .split-view:focus')
    expect(css).toContain('.shell .split-list:focus')
    expect(css).toContain('.shell .split-detail:focus')
    expect(css).toContain('.shell .split-list > div:focus')
    expect(css).toContain('.shell .split-detail > div:focus')
    expect(css).toContain('.shell > .main > div:focus')
  })
})
