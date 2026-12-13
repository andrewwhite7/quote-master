import { describe, it, expect } from 'vitest'
import { bulletSuggestions, isSuggestible } from '../../app/utils/bulletSuggestions'

const opt = (features: string[]) => ({ features }) as any
const quote = (createdAt: string, ...opts: string[][]) => ({ createdAt, options: opts.map(opt) }) as any

describe('bulletSuggestions', () => {
  it('ranks by use, then recency', () => {
    const qs = [
      quote('2026-01-01', ['Full safety inspection', 'Free estimate']),
      quote('2026-02-01', ['Full safety inspection', 'Cleanup included']),
      quote('2026-03-01', ['Photo report']),
    ]
    expect(bulletSuggestions([], qs)).toEqual(['Full safety inspection', 'Photo report', 'Cleanup included', 'Free estimate'])
  })
  it('hides bullets already on the option, ignoring case and spacing', () => {
    const qs = [quote('2026-01-01', ['Full safety inspection', 'Free estimate'])]
    expect(bulletSuggestions(['  full  SAFETY inspection '], qs)).toEqual(['Free estimate'])
  })
  it('does not suggest a bullet twice', () => {
    const qs = [quote('2026-01-01', ['Free estimate', 'free estimate'])]
    expect(bulletSuggestions([], qs)).toEqual(['Free estimate'])
  })
  it('includes template bullets after quote bullets', () => {
    expect(bulletSuggestions([], [quote('2026-01-01', ['A'])], [{ options: [opt(['B'])] }])).toEqual(['A', 'B'])
  })
  it('drops supplier names but keeps DuraMaster', () => {
    expect(isSuggestible('LiftMaster 2420L opener')).toBe(false)
    expect(isSuggestible('Genie belt drive')).toBe(false)
    expect(isSuggestible('Lifetime DuraMaster springs')).toBe(true)
  })
  it('drops blanks, long paragraphs and warranty-term lines', () => {
    expect(isSuggestible('  ')).toBe(false)
    expect(isSuggestible('x'.repeat(61))).toBe(false)
    expect(isSuggestible('5-year spring warranty')).toBe(false)
    expect(isSuggestible('Transferable warranty')).toBe(true)
  })
  it('respects the limit and handles no data', () => {
    expect(bulletSuggestions([], [])).toEqual([])
    const qs = [quote('2026-01-01', ['A', 'B', 'C'])]
    expect(bulletSuggestions([], qs, [], 2)).toHaveLength(2)
  })
})
