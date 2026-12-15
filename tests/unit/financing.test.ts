import { describe, expect, it } from 'vitest'
import { h } from 'vue'
import { renderToString } from 'vue/server-renderer'
import FinancingPreview from '~/components/FinancingPreview.vue'
import { previewMonths, type FinancingSettings } from '~/utils/financing'
import { baseSettings } from '~/utils/seedGuard'

async function lines(settings: FinancingSettings) {
  const months = previewMonths(settings)
  return Promise.all([1999, 2499, 3150, 0].map(async total => {
    const html = await renderToString(h(FinancingPreview, { total, months }))
    return html.replace(/<[^>]*>/g, '').trim()
  }))
}

describe('quote financing previews', () => {
  it('defaults to off and 36 months for both company types', async () => {
    for (const onboarded of [false, true]) {
      const settings = baseSettings(onboarded)
      expect(settings.financingTerm).toBe(36)
      expect(await lines(settings)).toEqual(['', '', '', ''])
    }
    expect(await lines({ financingTerm: 12, showFinancing: false })).toEqual(['', '', '', ''])
  })

  it('rounds each option independently, including half dollars, and hides zero', async () => {
    expect(await lines({ showFinancing: true })).toEqual([
      'or ~$56/mo with financing', 'or ~$69/mo with financing', 'or ~$88/mo with financing', '',
    ])
    expect(await lines({ showFinancing: true, financingTerm: 24 })).toEqual([
      'or ~$83/mo with financing', 'or ~$104/mo with financing', 'or ~$131/mo with financing', '',
    ])
  })
})
