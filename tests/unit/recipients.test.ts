import { describe, expect, it } from 'vitest'
import { MAX_RECIPIENTS, normalizeRecipients, parseRecipients } from '../../shared/utils/recipients'

describe('parseRecipients', () => {
  it('accepts the old single-string form', () => {
    expect(parseRecipients(' Cust@Example.com ')).toEqual({ ok: true, to: ['cust@example.com'] })
  })
  it('accepts several recipients and drops duplicates', () => {
    expect(parseRecipients(['a@example.com', 'b@example.com', 'A@example.com'])).toEqual({ ok: true, to: ['a@example.com', 'b@example.com'] })
  })
  it('rejects an empty list or blank string', () => {
    expect(parseRecipients('').ok).toBe(false)
    expect(parseRecipients([]).ok).toBe(false)
    expect(parseRecipients(undefined).ok).toBe(false)
  })
  it('rejects the whole send when any address is invalid', () => {
    const r = parseRecipients(['a@example.com', 'nope'])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('nope')
    expect(parseRecipients('a@b').ok).toBe(false)
    expect(parseRecipients('a b@example.com').ok).toBe(false)
  })
  it('caps the list size', () => {
    const many = Array.from({ length: MAX_RECIPIENTS + 1 }, (_, i) => `u${i}@example.com`)
    expect(parseRecipients(many).ok).toBe(false)
    expect(parseRecipients(many.slice(0, MAX_RECIPIENTS)).ok).toBe(true)
  })
})

describe('normalizeRecipients', () => {
  it('trims, lowercases, drops blanks', () => {
    expect(normalizeRecipients([' A@x.com', '', 'a@X.com', null])).toEqual(['a@x.com'])
  })
})
