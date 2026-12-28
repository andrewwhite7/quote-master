import { describe, expect, it } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import FinancingPreview from '~/components/FinancingPreview.vue'
import {
  clampApr,
  financingApplicationUrlProblem,
  financingApplyHref,
  financingFromQuote,
  financingPreviewFields,
  formatApr,
  formatFinancingLine,
  formatFinancingNote,
  monthlyPayment,
  normalizeFinancingApplicationUrl,
  previewFinancing,
  previewMonths,
  roundedMonthlyPayment,
  showFinancingApplyCta,
  type FinancingPreviewTerms,
  type FinancingSettings,
} from '~/utils/financing'
import FinancingApplyCta from '~/components/FinancingApplyCta.vue'
import { baseSettings } from '~/utils/seedGuard'

async function lines(settings: FinancingSettings) {
  const preview = previewFinancing(settings)
  return Promise.all([1999, 2499, 3150, 0].map(async total => {
    const html = await renderToString(h(FinancingPreview, {
      total,
      months: preview?.months,
      apr: preview?.apr,
      aprMax: preview?.aprMax,
    }))
    return html.replace(/<[^>]*>/g, '').trim()
  }))
}

describe('quote financing previews', () => {
  it('defaults to off and 36 months for both company types', async () => {
    for (const onboarded of [false, true]) {
      const settings = baseSettings(onboarded)
      expect(settings.financingTerm).toBe(36)
      expect(settings.showFinancing).toBe(false)
      expect(settings.financingApr).toBe(9.9)
      expect(await lines(settings)).toEqual(['', '', '', ''])
    }
    expect(await lines({ financingTerm: 12, showFinancing: false })).toEqual(['', '', '', ''])
  })

  it('rounds each option independently at 0% APR, including half dollars, and hides zero', async () => {
    expect(await lines({ showFinancing: true })).toEqual([
      '~$56/mo · 36 mo at 0% APR',
      '~$69/mo · 36 mo at 0% APR',
      '~$88/mo · 36 mo at 0% APR',
      '',
    ])
    expect(await lines({ showFinancing: true, financingTerm: 24 })).toEqual([
      '~$83/mo · 24 mo at 0% APR',
      '~$104/mo · 24 mo at 0% APR',
      '~$131/mo · 24 mo at 0% APR',
      '',
    ])
  })

  it('uses amortized payments when a representative APR is set', async () => {
    expect(await lines({ showFinancing: true, financingApr: 9.9 })).toEqual([
      '~$64/mo · 36 mo at 9.9% APR',
      '~$81/mo · 36 mo at 9.9% APR',
      '~$101/mo · 36 mo at 9.9% APR',
      '',
    ])
  })

  it('shows a from-price when an APR range is set', async () => {
    expect(await lines({ showFinancing: true, financingApr: 0, financingAprMax: 9.9 })).toEqual([
      'from ~$56/mo · 36 mo at 0%–9.9% APR',
      'from ~$69/mo · 36 mo at 0%–9.9% APR',
      'from ~$88/mo · 36 mo at 0%–9.9% APR',
      '',
    ])
  })
})

describe('financing payment math', () => {
  it('keeps 0% APR as total divided by months', () => {
    expect(monthlyPayment(2499, 36, 0)).toBeCloseTo(2499 / 36)
    expect(roundedMonthlyPayment(1999, 36, 0)).toBe(56)
    expect(roundedMonthlyPayment(2499, 36, 0)).toBe(69)
    expect(roundedMonthlyPayment(3150, 36, 0)).toBe(88)
    expect(roundedMonthlyPayment(1999, 24, 0)).toBe(83)
    expect(roundedMonthlyPayment(2499, 24, 0)).toBe(104)
    expect(roundedMonthlyPayment(3150, 24, 0)).toBe(131)
  })

  it('treats unset APR as 0%', () => {
    expect(monthlyPayment(2499, 36)).toBeCloseTo(2499 / 36)
    expect(previewFinancing({ showFinancing: true })).toEqual({ months: 36, apr: 0 })
  })

  it('matches the standard amortization formula and Wisetack’s published example', () => {
    const principal = 5500
    const apr = 9.9
    const n = 24
    const r = apr / 100 / 12
    const expected = principal * (r * (1 + r) ** n) / ((1 + r) ** n - 1)
    expect(monthlyPayment(principal, n, apr)).toBeCloseTo(expected, 10)
    expect(monthlyPayment(principal, n, apr)).toBeCloseTo(253.54, 2)
    expect(roundedMonthlyPayment(principal, n, apr)).toBe(254)
  })

  it('includes interest so a non-zero APR payment is higher than total ÷ months', () => {
    expect(roundedMonthlyPayment(2499, 36, 9.9)).toBe(81)
    expect(roundedMonthlyPayment(2499, 36, 9.9)).toBeGreaterThan(roundedMonthlyPayment(2499, 36, 0))
    expect(roundedMonthlyPayment(1999, 36, 9.9)).toBe(64)
    expect(roundedMonthlyPayment(3150, 36, 9.9)).toBe(101)
  })

  it('rounds half dollars away from zero via Math.round', () => {
    expect(roundedMonthlyPayment(3150, 36, 0)).toBe(88)
    expect(Math.round(87.5)).toBe(88)
  })

  it('returns 0 for empty, zero, or invalid totals and terms', () => {
    expect(monthlyPayment(0, 36, 9.9)).toBe(0)
    expect(monthlyPayment(-10, 36, 9.9)).toBe(0)
    expect(monthlyPayment(2499, 0, 9.9)).toBe(0)
    expect(monthlyPayment(Number.NaN, 36, 9.9)).toBe(0)
    expect(roundedMonthlyPayment(0, 36, 0)).toBe(0)
  })

  it('clamps APR into 0%–35.9% and ignores junk', () => {
    expect(clampApr(undefined)).toBe(0)
    expect(clampApr(null)).toBe(0)
    expect(clampApr('')).toBe(0)
    expect(clampApr(-2)).toBe(0)
    expect(clampApr(9.94)).toBe(9.9)
    expect(clampApr(40)).toBe(35.9)
    expect(clampApr('12.5')).toBe(12.5)
    expect(monthlyPayment(2499, 36, 40)).toBeCloseTo(monthlyPayment(2499, 36, 35.9))
  })
})

describe('financing formatting helpers', () => {
  const zero: FinancingPreviewTerms = { months: 36, apr: 0 }
  const representative: FinancingPreviewTerms = { months: 36, apr: 9.9 }
  const range: FinancingPreviewTerms = { months: 36, apr: 0, aprMax: 9.9 }

  it('formats APR with one decimal only when needed', () => {
    expect(formatApr(0)).toBe('0')
    expect(formatApr(9.9)).toBe('9.9')
    expect(formatApr(10)).toBe('10')
  })

  it('puts the term and rate next to the monthly figure', () => {
    expect(formatFinancingLine(2499, representative)).toBe('~$81/mo · 36 mo at 9.9% APR')
    expect(formatFinancingLine(2499, zero)).toBe('~$69/mo · 36 mo at 0% APR')
    expect(formatFinancingLine(2499, range)).toBe('from ~$69/mo · 36 mo at 0%–9.9% APR')
    expect(formatFinancingLine(0, representative)).toBe('')
  })

  it('writes the live footnote without naming a financing provider', () => {
    expect(formatFinancingNote(representative)).toBe(
      'Estimate based on 36 months at 9.9% APR. Actual terms set by the financing provider after approval.',
    )
    expect(formatFinancingNote(zero)).toBe(
      'Estimate based on 36 months at 0% APR. Actual terms set by the financing provider after approval.',
    )
    expect(formatFinancingNote(range)).toBe(
      'Estimate based on 36 months at 0%–9.9% APR, using the lowest rate. Actual terms set by the financing provider after approval.',
    )
    expect(formatFinancingNote(representative)).not.toMatch(/Wisetack|Housecall Pro/)
  })

  it('keeps hidden-when-off behavior and reads APR from a shared quote', () => {
    expect(previewMonths({ showFinancing: false, financingTerm: 24 })).toBeUndefined()
    expect(financingPreviewFields({ showFinancing: false, financingApr: 9.9 })).toEqual({})
    expect(financingPreviewFields({ showFinancing: true, financingTerm: 24, financingApr: 9.9 })).toEqual({
      previewMonths: 24,
      previewApr: 9.9,
    })
    expect(financingFromQuote({ previewMonths: 36 })).toEqual({ months: 36, apr: 0 })
    expect(financingFromQuote({ previewMonths: 36, previewApr: 9.9, previewAprMax: 17.9 })).toEqual({
      months: 36, apr: 9.9, aprMax: 17.9,
    })
    expect(financingFromQuote({})).toBeUndefined()
  })
})

describe('financing application URL', () => {
  it('accepts a trimmed https URL and treats empty as a clear', () => {
    expect(financingApplicationUrlProblem('')).toBeNull()
    expect(financingApplicationUrlProblem('   ')).toBeNull()
    expect(financingApplicationUrlProblem(null)).toBeNull()
    expect(normalizeFinancingApplicationUrl('  https://apply.example.com/prequal  ')).toBe('https://apply.example.com/prequal')
    expect(normalizeFinancingApplicationUrl('')).toBe('')
    expect(normalizeFinancingApplicationUrl('   ')).toBe('')
  })

  it('rejects http, javascript, data, and malformed URLs', () => {
    for (const bad of [
      'http://apply.example.com/prequal',
      'javascript:alert(1)',
      'data:text/html,hi',
      'https://',
      'https://not a host',
      'not-a-url',
      'ftp://apply.example.com',
      '//apply.example.com',
    ]) {
      expect(financingApplicationUrlProblem(bad), bad).toMatch(/https:\/\//)
      expect(normalizeFinancingApplicationUrl(bad), bad).toBe('')
    }
  })

  it('shows Apply only when financing is on, the URL is https, and a total is positive', () => {
    const url = 'https://apply.example.com/prequal'
    expect(financingApplyHref({ showFinancing: true, financingApplicationUrl: url })).toBe(url)
    expect(financingApplyHref({ showFinancing: false, financingApplicationUrl: url })).toBe('')
    expect(financingApplyHref({ showFinancing: true, financingApplicationUrl: 'http://apply.example.com' })).toBe('')
    expect(financingApplyHref({ showFinancing: true })).toBe('')
    expect(showFinancingApplyCta({ href: url, totals: [1999, 0] })).toBe(true)
    expect(showFinancingApplyCta({ href: url, totals: [0, 0] })).toBe(false)
    expect(showFinancingApplyCta({ href: '', totals: [1999] })).toBe(false)
    expect(showFinancingApplyCta({ href: 'javascript:alert(1)', totals: [1999] })).toBe(false)
    expect(financingPreviewFields({ showFinancing: true, financingTerm: 24, financingApr: 9.9, financingApplicationUrl: url })).toEqual({
      previewMonths: 24,
      previewApr: 9.9,
      financingApplicationUrl: url,
    })
    expect(financingPreviewFields({ showFinancing: false, financingApplicationUrl: url })).toEqual({})
    expect(financingPreviewFields({ showFinancing: true, financingApplicationUrl: 'http://apply.example.com' })).toEqual({
      previewMonths: 36,
      previewApr: 0,
    })
  })

  it('renders the Apply button only for a safe https href and a positive total', async () => {
    const shown = await renderToString(h(FinancingApplyCta, {
      href: 'https://apply.example.com/prequal',
      totals: [2499],
    }))
    expect(shown).toContain('Apply for financing')
    expect(shown).toContain('href="https://apply.example.com/prequal"')
    expect(shown).toContain('target="_blank"')
    expect(shown).toContain('rel="noopener noreferrer"')
    expect(shown).not.toMatch(/Wisetack|Hearth|Synchrony/)

    const hiddenOff = await renderToString(h(FinancingApplyCta, { href: '', totals: [2499] }))
    const hiddenZero = await renderToString(h(FinancingApplyCta, { href: 'https://apply.example.com/prequal', totals: [0] }))
    const hiddenBad = await renderToString(h(FinancingApplyCta, { href: 'javascript:alert(1)', totals: [2499] }))
    expect(hiddenOff).not.toContain('Apply for financing')
    expect(hiddenZero).not.toContain('Apply for financing')
    expect(hiddenBad).not.toContain('Apply for financing')
  })
})
