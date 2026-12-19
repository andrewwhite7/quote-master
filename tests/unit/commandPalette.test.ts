// @vitest-environment happy-dom
import { computed, createApp, h, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import CommandPalette from '../../app/components/CommandPalette.vue'
import type { SavedCustomer } from '../../app/utils/types'

const customer = (o: Partial<SavedCustomer> & { id: string, name: string }): SavedCustomer => ({
  phone: '555-0100',
  email: `${o.id}@example.test`,
  address: '12 Pine St',
  notes: '',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...o,
})

const customers = [
  customer({ id: 'c1', name: 'Jordan Hale' }),
  customer({ id: 'c3', name: 'Jordan Blake', phone: '555-0111', email: 'blake@example.test', address: '3 Elm' }),
]

let app: ReturnType<typeof createApp> | undefined
const push = vi.fn()

function stubPalette(open: { value: boolean }) {
  for (const [key, value] of Object.entries({
    ref, computed, watch, nextTick, onMounted, onUnmounted,
    useCommandPalette: () => ({
      open,
      show: () => { open.value = true },
      hide: () => { open.value = false },
    }),
    useStore: () => ({
      state: { customers, quotes: [], jobs: [], invoices: [] },
    }),
    useSession: () => ({ can: { revenue: true } }),
    useRouter: () => ({ push }),
  })) vi.stubGlobal(key, value)
}

async function mountOpenPalette() {
  const open = ref(true)
  stubPalette(open)
  const host = document.createElement('div')
  document.body.appendChild(host)
  app = createApp(CommandPalette)
  app.component('UIcon', { render: () => h('span') })
  app.component('EmptyState', { props: ['icon', 'title', 'compact'], template: '<div class="empty-state"><h2 class="es-title">{{ title }}</h2><slot /><slot name="action" /></div>' })
  app.component('UButton', { template: '<button type="button"><slot /></button>' })
  app.mount(host)
  await nextTick()
  await nextTick()
  return open
}

function palette() {
  return document.querySelector('[data-testid="command-palette"]')
}

function input() {
  return palette()?.querySelector('input') as HTMLInputElement
}

function row(id: string) {
  return palette()?.querySelector(`[data-hit="${id}"]`) as HTMLButtonElement | null
}

function activeTitle() {
  return palette()?.querySelector('.cp-row.on strong')?.textContent ?? ''
}

async function typeQuery(value: string) {
  const field = input()
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  await nextTick()
  await nextTick()
}

afterEach(() => {
  app?.unmount()
  app = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
  push.mockReset()
})

it('types a matching query without freezing, then keeps a non-first customer on New quote for that customer', async () => {
  await mountOpenPalette()
  expect(palette()).toBeTruthy()

  await typeQuery('jordan')

  const customerRows = [...(palette()?.querySelectorAll('[data-hit^="customer-"]') ?? [])]
  expect(customerRows.length).toBeGreaterThanOrEqual(2)
  expect(palette()?.textContent).toContain('Jordan Hale')
  expect(palette()?.textContent).toContain('Jordan Blake')

  const labels = [...(palette()?.querySelectorAll('.cp-label') ?? [])].map((el) => el.textContent)
  expect(labels.at(-1)).toBe('Actions')
  expect(labels[0]).toBe('Customers')

  const second = customerRows[1] as HTMLButtonElement
  const secondId = second.dataset.hit!.replace(/^customer-/, '')
  const secondName = second.querySelector('strong')?.textContent ?? ''
  second.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
  await nextTick()
  await nextTick()
  expect(activeTitle()).toBe(secondName)

  const action = [...(palette()?.querySelectorAll('[data-hit^="action-quote-for-"]') ?? [])]
    .find((el) => (el as HTMLElement).dataset.hit === `action-quote-for-${secondId}`) as HTMLButtonElement | undefined
  expect(action).toBeTruthy()
  expect(action!.textContent).toContain(`New quote for ${secondName}`)

  action!.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
  await nextTick()
  await nextTick()
  await nextTick()

  expect(activeTitle()).toBe(`New quote for ${secondName}`)
  expect(palette()?.querySelector(`[data-hit="action-quote-for-${secondId}"]`)).toBeTruthy()
  expect(palette()?.querySelector('.cp-row.on')?.getAttribute('data-hit')).toBe(`action-quote-for-${secondId}`)

  action!.click()
  await nextTick()
  expect(push).toHaveBeenCalledWith(`/customers/${secondId}?new=1`)
}, 5000)

it('opens the top entity match on Enter after a matching query', async () => {
  await mountOpenPalette()
  await typeQuery('jordan')
  const first = palette()?.querySelector('[data-hit^="customer-"]') as HTMLButtonElement
  expect(first).toBeTruthy()
  expect(activeTitle()).toBe(first.querySelector('strong')?.textContent)

  palette()?.querySelector('.cp-panel')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  await nextTick()
  const customerId = first.dataset.hit!.replace(/^customer-/, '')
  expect(push).toHaveBeenCalledWith(`/customers/${customerId}`)
}, 5000)
