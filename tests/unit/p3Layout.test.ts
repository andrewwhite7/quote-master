import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const quote = readFileSync(new URL('../../app/components/QuoteDocument.vue', import.meta.url), 'utf8')
const handoff = readFileSync(new URL('../../app/components/CustomerHandoff.vue', import.meta.url), 'utf8')
const present = readFileSync(new URL('../../app/pages/q/[id]/present.vue', import.meta.url), 'utf8')
const today = readFileSync(new URL('../../app/pages/index.vue', import.meta.url), 'utf8')

describe('approved Present Mode layout', () => {
  it('keeps the close control clear of the quote header', () => {
    expect(quote).toContain('.hero:not(.compact) .top { padding-bottom: 4px; }')
    expect(quote).toContain('.headline { margin-top: 24px;')
    expect(present).toContain('margin-left: 4px')
    expect(present).toContain('width: 48px; height: 48px')
  })

  it('lets the approval summary card fill the content column', () => {
    expect(quote).toContain('class="approved-head"')
    expect(quote).toContain('.approved-banner :deep(.summary-card) { width: 100%; max-width: none; }')
    expect(quote).toContain('background: transparent; padding: 0; margin-bottom: 22px;')
    expect(quote).toContain('.options.single.approved { grid-template-columns: minmax(0, 1fr); justify-content: stretch; }')
    expect(quote).toContain('.options.approved { padding-left: 0; padding-right: 0; }')
    expect(handoff).toContain('max-width: none')
    expect(handoff).toContain('.handoff.compact .summary-card { margin-inline: auto; max-width: 720px; }')
  })
})

describe('Present Mode walkthrough navigation', () => {
  it('keeps Back and Next from shrinking and uses a count for 6+ options', () => {
    expect(quote).toContain('presented.value.length <= 5 && walkDotsFit.value')
    expect(quote).toContain('class="walk-index tabular"')
    expect(quote).toContain('.walk-back, .walk-next { flex: 0 0 auto; }')
    expect(quote).toContain('.steps { flex: 1 1 auto;')
    expect(quote).toContain('min-width: 0; overflow: hidden;')
  })
})

describe('Today Needs Attention labels', () => {
  it('wraps the full label on a phone and frees the landscape rail', () => {
    expect(today).toContain('white-space: normal; overflow-wrap: anywhere;')
    expect(today).not.toContain('.need-copy strong {\n  font-size: 15px; font-weight: 600; color: var(--sf-ink, var(--ink));\n  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;')
    expect(today).toContain('@media (min-width: 1024px)')
    expect(today).toContain('.need-chev { display: none; }')
  })
})
