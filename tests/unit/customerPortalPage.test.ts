// @vitest-environment happy-dom
import { computed, createApp, h, nextTick, onMounted, ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Portal from '../../app/pages/c/[token].vue'
import { activeBrand } from '../../app/utils/brand'
import type { StatusStyle } from '../../app/utils/status'

const route = { params: { token: 'sandbox' }, fullPath: '/c/sandbox' }
const business = { name: 'QA Sandbox', brand: 'teal' }
const fetchPortal = vi.fn()
let app: ReturnType<typeof createApp>

function mount() {
  for (const [key, value] of Object.entries({
    ref, computed, onMounted, useRoute: () => route, definePageMeta: vi.fn(),
    useHead: vi.fn(), $fetch: fetchPortal,
  })) vi.stubGlobal(key, value)
  const root = document.createElement('div')
  app = createApp(Portal)
  app.component('StatusBadge', {
    props: ['status'],
    render() {
      const status: StatusStyle = this.status
      return h('span', { class: status.icon }, status.label)
    },
  })
  app.component('NuxtLink', { render: () => null })
  app.mount(root)
  return root
}

afterEach(() => {
  app.unmount()
  vi.unstubAllGlobals()
  fetchPortal.mockReset()
  history.replaceState(null, '')
  activeBrand.value = 'navy'
})

it.each([429, 503])('keeps branding through a %i and retries on request', async statusCode => {
  history.replaceState({ current: route.fullPath, portalBrand: business }, '')
  fetchPortal.mockRejectedValueOnce({ statusCode }).mockResolvedValueOnce({
    business, quotes: [], invoices: [], warranties: [],
  })
  const root = mount()
  await nextTick()
  expect(root.textContent).toContain('Loading')
  expect(root.textContent).toContain(business.name)
  await nextTick()
  expect(activeBrand.value).toBe('teal')
  expect(root.textContent).toContain(business.name)
  expect(root.textContent).not.toContain('Link not available')
  expect(root.querySelector('button')?.textContent).toBe('Try again')
  root.querySelector('button')!.click()
  await nextTick()
  await nextTick()
  expect(fetchPortal).toHaveBeenCalledTimes(2)
  expect(root.querySelectorAll('.portal-empty')).toHaveLength(3)
})

it('keeps 404 final and ignores branding from another link', async () => {
  history.replaceState({ current: '/c/other', portalBrand: business }, '')
  fetchPortal.mockRejectedValueOnce({ status: 404 })
  const root = mount()
  await nextTick()
  await nextTick()
  expect(root.textContent).toContain('Link not available')
  expect(root.textContent).not.toContain(business.name)
  expect(root.querySelector('button')).toBeNull()
})

it('passes customer labels and icons to the shared badge', async () => {
  fetchPortal.mockResolvedValueOnce({
    business,
    quotes: [{ number: 1, status: 'sent', total: 0 }],
    invoices: [{ number: 1, status: 'paid', amount: 0 }, { number: 2, status: 'partial', amount_paid: 1, balance_due: 2 }],
    warranties: [{ name: 'Coverage', status: 'Covered', components: [
      { label: 'A', status: 'Expired' }, { label: 'B', status: 'Voided' },
    ] }],
  })
  const root = mount()
  await nextTick()
  await nextTick()
  expect(Array.from(root.querySelectorAll('[class^="i-lucide-"]'), el => el.textContent))
    .toEqual(['Awaiting your approval', 'Paid', 'Partly paid', 'Covered', 'Expired', 'Voided'])
  expect(history.state.portalBrand).toEqual(business)
})

it('shows Apply for financing only for a safe https link and a positive quote total', async () => {
  fetchPortal.mockResolvedValueOnce({
    business,
    quotes: [{ number: 1, status: 'sent', total: 1999, totalHigh: 2499 }],
    invoices: [],
    warranties: [],
    financingApplyUrl: 'https://apply.example.com/prequal',
  })
  const shown = mount()
  await nextTick()
  await nextTick()
  const apply = shown.querySelector('[data-testid="financing-apply"]') as HTMLAnchorElement | null
  expect(apply?.textContent).toBe('Apply for financing')
  expect(apply?.getAttribute('href')).toBe('https://apply.example.com/prequal')
  expect(apply?.getAttribute('target')).toBe('_blank')
  expect(apply?.getAttribute('rel')).toBe('noopener noreferrer')
  expect(shown.textContent).not.toMatch(/Wisetack|Hearth|Synchrony/)
})

it('hides Apply for financing when the portal URL is not https', async () => {
  fetchPortal.mockResolvedValueOnce({
    business,
    quotes: [{ number: 1, status: 'sent', total: 1999 }],
    invoices: [],
    warranties: [],
    financingApplyUrl: 'javascript:alert(1)',
  })
  const hidden = mount()
  await nextTick()
  await nextTick()
  expect(hidden.querySelector('[data-testid="financing-apply"]')).toBeNull()
})
