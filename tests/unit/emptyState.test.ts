/**
 * @vitest-environment happy-dom
 */
import { createApp, h, nextTick } from 'vue'
import { describe, expect, it } from 'vitest'
import EmptyState from '../../app/components/EmptyState.vue'
import {
  emptyListAction,
  emptyListCopy,
  filteredEmptyCopy,
  listEmptyKind,
  pickerEmptyCopy,
  todayEmptyCopy,
} from '../../app/utils/emptyState'

const office = { manage: true, revenue: true }
const tech = { manage: false, revenue: false }

describe('listEmptyKind', () => {
  it('treats a list with rows as a list', () => {
    expect(listEmptyKind({ total: 3, visible: 2, query: 'ann' })).toBe('list')
  })
  it('treats zero stored rows as a true empty list, even if a search is typed', () => {
    expect(listEmptyKind({ total: 0, visible: 0 })).toBe('empty')
    expect(listEmptyKind({ total: 0, visible: 0, query: 'spring' })).toBe('empty')
  })
  it('treats stored rows that the search or filter hides as filtered', () => {
    expect(listEmptyKind({ total: 4, visible: 0, query: 'nope' })).toBe('filtered')
    expect(listEmptyKind({ total: 4, visible: 0, filtered: true })).toBe('filtered')
  })
})

describe('filteredEmptyCopy', () => {
  it('names the query and offers Clear search', () => {
    expect(filteredEmptyCopy({ query: '  oak  ', noun: 'quotes' })).toEqual({
      icon: 'i-lucide-search-x',
      title: 'No matches for “oak”',
      body: 'Nothing in quotes matches that search.',
      actionLabel: 'Clear search',
    })
  })
  it('offers Reset filters when the miss is a filter, not a search', () => {
    expect(filteredEmptyCopy({ noun: 'jobs', hasFilters: true })).toMatchObject({
      title: 'No jobs match',
      actionLabel: 'Reset filters',
    })
  })
})

describe('role-safe empty actions', () => {
  it('lets every role start a quote, job, or customer', () => {
    expect(emptyListAction('quotes', tech)?.label).toBe('New quote')
    expect(emptyListAction('jobs', tech)?.label).toBe('New job')
    expect(emptyListAction('customers', tech)?.label).toBe('Add customer')
  })
  it('hides invoice, template, and pricebook actions from a tech', () => {
    expect(emptyListAction('invoices', tech)).toBeNull()
    expect(emptyListAction('templates', tech)).toBeNull()
    expect(emptyListAction('pricebook', tech)).toBeNull()
    expect(emptyListCopy('invoices', tech).action).toBeNull()
  })
  it('offers office actions to owners and admins', () => {
    expect(emptyListAction('invoices', office)).toEqual({ label: 'Quick bill', to: '/invoices/quick-bill' })
    expect(emptyListAction('templates', office)?.label).toBe('New template')
    expect(emptyListCopy('templates', office).body).toBe('Save a common repair once and reuse it on every estimate.')
  })
})

describe('todayEmptyCopy', () => {
  it('asks the office to schedule a job on an open day', () => {
    expect(todayEmptyCopy({ tech: false, mineOnly: false, unscheduled: 0 })).toMatchObject({
      title: 'No jobs scheduled today',
      action: { label: 'Schedule a job', to: '/jobs/new' },
    })
  })
  it('points at unscheduled work before offering a new job', () => {
    expect(todayEmptyCopy({ tech: false, mineOnly: false, unscheduled: 2 }).action).toEqual({
      label: 'See unscheduled',
      to: '/jobs?filter=unscheduled',
    })
  })
  it('does not offer Show everyone to a tech', () => {
    const copy = todayEmptyCopy({ tech: true, mineOnly: true, unscheduled: 3 })
    expect(copy.title).toBe('No jobs for you today')
    expect(copy.action).toEqual({ label: 'New job', to: '/jobs/new' })
  })
  it('lets an owner leave the Mine filter', () => {
    expect(todayEmptyCopy({ tech: false, mineOnly: true, unscheduled: 0 }).action).toEqual({ label: 'Show everyone' })
  })
})

describe('pickerEmptyCopy', () => {
  it('teaches an empty customer picker, then switches to Clear search', () => {
    expect(pickerEmptyCopy({ kind: 'customers', total: 0 }).title).toBe('No saved customers yet')
    expect(pickerEmptyCopy({ kind: 'customers', total: 2, query: 'zzz' })).toMatchObject({
      title: 'No matches for “zzz”',
      action: { label: 'Clear search' },
    })
  })
  it('hides Open pricebook from a tech when the catalog is empty', () => {
    expect(pickerEmptyCopy({ kind: 'catalog', total: 0, manage: false }).action).toBeNull()
    expect(pickerEmptyCopy({ kind: 'catalog', total: 0, manage: true }).action).toEqual({
      label: 'Open pricebook',
      to: '/pricebook',
    })
  })
})

describe('EmptyState', () => {
  async function render(props: { icon: string, title: string, compact?: boolean }, slots: { default?: string, action?: string } = {}) {
    const root = document.createElement('div')
    const app = createApp({
      render: () => h(EmptyState, props, {
        default: slots.default ? () => slots.default : undefined,
        action: slots.action ? () => h('button', { type: 'button' }, slots.action) : undefined,
      }),
    })
    app.component('UIcon', { render: () => h('span', { class: 'ico' }) })
    app.mount(root)
    await nextTick()
    return { root, unmount: () => app.unmount() }
  }

  it('renders the teaching empty list with one action', async () => {
    const view = await render(
      { icon: 'i-lucide-files', title: 'No templates yet' },
      { default: 'Save a common repair once and reuse it on every estimate.', action: 'New template' },
    )
    expect(view.root.querySelector('.es-title')?.textContent).toBe('No templates yet')
    expect(view.root.querySelector('h1, h2, h3')).toBeNull()
    expect(view.root.textContent).toContain('Save a common repair once and reuse it on every estimate.')
    expect(view.root.querySelector('button')?.textContent).toBe('New template')
    expect(view.root.querySelector('.empty-state')?.classList.contains('compact')).toBe(false)
    view.unmount()
  })

  it('renders a compact filtered state for pickers', async () => {
    const view = await render(
      { icon: 'i-lucide-search-x', title: 'No matches for “oak”', compact: true },
      { default: 'Nothing in customers matches that search.', action: 'Clear search' },
    )
    expect(view.root.querySelector('.empty-state')?.classList.contains('compact')).toBe(true)
    expect(view.root.querySelector('button')?.textContent).toBe('Clear search')
    view.unmount()
  })
})
