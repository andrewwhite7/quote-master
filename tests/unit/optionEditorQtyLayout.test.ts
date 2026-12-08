import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const src = readFileSync(new URL('../../app/components/OptionEditor.vue', import.meta.url), 'utf8')
const css = src.slice(src.indexOf('<style scoped>'))

describe('OptionEditor qty stepper layout', () => {
  it('uses a 44 / flexible / 44 grid so the qty input cannot collapse', () => {
    expect(css).toMatch(/\.stepper-qty \{[^}]*display: grid;[^}]*grid-template-columns: 44px minmax\(56px, 1fr\) 44px/)
  })
  it('locks the qty group at 152px', () => {
    expect(css).toMatch(/\.mini:first-child \{[^}]*flex: 0 0 152px/)
  })
  it('keeps a 56px min width on the qty input, even under .body .input', () => {
    expect(css).toMatch(/\.stepper-qty \.qty \{[^}]*min-width: 56px/)
    expect(css).toMatch(/\.body \.stepper-qty \.qty \{[^}]*min-width: 56px/)
  })
  it('keeps taps at least 44px', () => {
    expect(css).toMatch(/\.step-btn \{[^}]*min-width: 44px;[^}]*min-height: 44px/)
    expect(css).toMatch(/\.rm \{[^}]*min-height: 44px/)
  })
  it('stacks Qty/Price then Cost/remove under 400px', () => {
    expect(css).toMatch(/@media \(max-width: 399\.98px\)[\s\S]*\.nums \{[^}]*grid-template-columns: 152px minmax\(0, 1fr\)/)
  })
})
