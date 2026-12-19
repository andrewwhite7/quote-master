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

  it('shows the tune-up list to the office and hides it from techs', () => {
    const office = navItems({ manage: true, revenue: true })
    const tune = office.find((item) => item.to === '/tune-up')
    expect(tune).toMatchObject({ side: true, more: true, label: 'Due for a tune-up' })
    expect(tune?.match('/tune-up')).toBe(true)
    expect(navItems({ manage: false, revenue: false }).some((item) => item.to === '/tune-up')).toBe(false)
  })

  it('shows reports to the office and hides them from techs', () => {
    const office = navItems({ manage: true, revenue: true })
    const reports = office.find((item) => item.to === '/reports')
    expect(reports).toMatchObject({ side: true, more: true, label: 'Reports' })
    expect(reports?.match('/reports')).toBe(true)
    expect(office.find((item) => item.to === '/more')?.match('/reports')).toBe(true)
    expect(navItems({ manage: false, revenue: false }).some((item) => item.to === '/reports')).toBe(false)
  })

  it('calls the home item My Day for a tech and Today for the office', () => {
    expect(navItems({ manage: false, revenue: false }, 'My Day').find((item) => item.to === '/')?.label).toBe('My Day')
    expect(navItems({ manage: true, revenue: true }).find((item) => item.to === '/')?.label).toBe('Today')
    expect(navItems({ manage: true, revenue: true }, 'Today').find((item) => item.to === '/')?.tab).toBe(true)
  })
})
