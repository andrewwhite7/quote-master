// @vitest-environment happy-dom
import { computed, createApp, h, nextTick, onMounted, reactive, ref, Suspense, type Component } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import Drafts from '~/pages/template-drafts.vue'
import Saved from '~/pages/templates/[id].vue'

async function renderPage(page: Component) {
  const root = document.createElement('div')
  const app = createApp(() => h(Suspense, null, { default: () => h(page) }))
  for (const name of ['NuxtLink', 'UButton', 'EmptyState', 'OptionEditor', 'SyncChip']) {
    app.component(name, { render: () => null })
  }
  app.mount(root)
  await new Promise(resolve => setTimeout(resolve, 0))
  return { root, unmount: () => app.unmount() }
}

afterEach(() => vi.unstubAllGlobals())

it('shows the saved template price when picking an add-on outside draft evidence', async () => {
  const addon = { id: 'extra', name: 'Sandbox roller', price: 69 }
  const template = { id: 'test', name: 'QA Sandbox', category: '', options: [], addOnIds: [] }
  const draft = { id: 'draft', template, evidence: { items: [] } }
  const query = {
    select: () => query,
    eq: () => query,
    order: async () => ({ data: [draft] }),
  }
  for (const [key, value] of Object.entries({
    computed, ref, reactive, onMounted, definePageMeta: vi.fn(),
    useRoute: () => ({ query: {}, params: { id: template.id } }),
    useRouter: vi.fn(), useApi: vi.fn(),
    useSession: () => ({ can: { manage: true }, session: { member: { orgId: 'qa-sandbox' } } }),
    useStore: () => ({ state: { catalog: [addon], templates: [template] } }),
    useTrade: () => ({
      catalogForTrade: (catalog: unknown[]) => catalog,
      templatesForTrade: (templates: unknown[]) => templates,
      copy: { templateCategoryPlaceholder: 'Springs, Openers, Doors…' },
    }),
    useSupabaseClient: () => ({ from: () => query }),
  })) vi.stubGlobal(key, value)

  const drafts = await renderPage(Drafts)
  drafts.root.querySelector<HTMLButtonElement>('[aria-label="Add an add-on from the price book"]')!.click()
  await nextTick()
  drafts.root.querySelector<HTMLButtonElement>('[role="option"]')!.click()
  await nextTick()
  const row = drafts.root.querySelector('.lines li')!
  expect(row.textContent).toContain(addon.name)
  expect.soft(row.textContent).toContain('Price $69')
  drafts.unmount()

  const saved = await renderPage(Saved)
  expect(saved.root.querySelector<HTMLInputElement>('.extra-row input')!.checked).toBe(true)
  expect(saved.root.querySelector('.extra-row .tabular')!.textContent).toBe('$69')
  saved.unmount()
})
