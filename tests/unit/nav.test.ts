import { describe, expect, it } from 'vitest'
import { navItems } from '../../app/utils/nav'

describe('invoice navigation', () => {
  it('shows invoices to the office in the sidebar and More, with the correct active item', () => {
    const items = navItems({ manage: true, revenue: true })
    const invoice = items.find((item) => item.to === '/invoices')
    expect(invoice).toMatchObject({ side: true, more: true })
    expect(invoice?.match('/invoices/123')).toBe(true)
    expect(items.find((item) => item.to === '/jobs')?.match('/invoices/123')).toBe(false)
    expect(items.find((item) => item.to === '/more')?.match('/invoices')).toBe(true)
  })

  it('hides invoices from tech navigation', () => {
    expect(navItems({ manage: false, revenue: false }).some((item) => item.to === '/invoices')).toBe(false)
  })
})
