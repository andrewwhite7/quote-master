import { reactive, watch, toRaw } from 'vue'
import type { AddOn, CatalogItem, Quote, QuoteOption, Settings, Template } from '~/utils/types'
import { uid, cloneOption, lineFromCatalog, linksTo, refreshLine } from '~/utils/helpers'
import { seedCatalog, seedSettings, seedTemplates } from '~/utils/seed'

// All data lives on this device in localStorage, one key per collection.
// Writes are debounced so typing in a field doesn't serialise on every keystroke.

const KEYS = {
  quotes: 'qm.quotes',
  templates: 'qm.templates',
  catalog: 'qm.catalog',
  settings: 'qm.settings',
} as const

interface State {
  quotes: Quote[]
  templates: Template[]
  catalog: CatalogItem[]
  settings: Settings
}

let state: State | null = null

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

function init(): State {
  const catalog = read<CatalogItem[]>(KEYS.catalog) ?? seedCatalog()
  const s = reactive<State>({
    quotes: read<Quote[]>(KEYS.quotes) ?? [],
    templates: read<Template[]>(KEYS.templates) ?? seedTemplates(catalog),
    catalog,
    settings: { ...seedSettings(), ...(read<Settings>(KEYS.settings) ?? {}) },
  })

  for (const k of Object.keys(KEYS) as (keyof State)[]) {
    let t: ReturnType<typeof setTimeout> | undefined
    const save = () => localStorage.setItem(KEYS[k], JSON.stringify(toRaw(s[k])))
    watch(() => s[k], () => {
      clearTimeout(t)
      t = setTimeout(save, 250)
    }, { deep: true, immediate: true })
    // Flush pending writes if the app is backgrounded or closed mid-edit.
    addEventListener('pagehide', save)
  }

  // One-time cleanup for data made before options had a warranty field:
  // move a "...warranty" bullet into the field. Only templates and drafts;
  // sent or approved quotes stay exactly as the customer saw them.
  const editable = [...s.templates.flatMap((t) => t.options), ...s.quotes.filter((q) => q.status === 'draft').flatMap((q) => q.options)]
  for (const o of editable) {
    if (o.warranty !== undefined) continue
    const i = o.features.findIndex((f) => /\bwarrant/i.test(f))
    o.warranty = i >= 0 ? o.features.splice(i, 1)[0] : ''
  }

  // Ask the browser not to evict our data under storage pressure.
  navigator.storage?.persist?.()
  return s
}

const addOnFromCatalog = (c: CatalogItem, variantId?: string): AddOn => {
  const { name, description, price, cost } = lineFromCatalog(c, variantId)
  return { id: uid(), name, description, price, cost, selected: false }
}

export function useStore() {
  if (!state) state = init()
  const s = state

  function newQuote(templateId?: string): Quote {
    const tpl = s.templates.find((t) => t.id === templateId)
    const now = new Date().toISOString()
    const q: Quote = {
      id: uid(),
      number: s.settings.nextNumber++,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      customer: { name: '', phone: '', email: '', address: '' },
      title: tpl?.name ?? 'Garage Door Service',
      note: '',
      options: tpl ? tpl.options.map(cloneOption) : [],
      addOns: tpl
        ? tpl.addOnIds.map((id) => s.catalog.find((c) => c.id === id)).filter(Boolean).map((c) => addOnFromCatalog(c!))
        : [],
      showItems: true,
    }
    s.quotes.unshift(q)
    return q
  }

  function duplicateQuote(id: string) {
    const src = s.quotes.find((q) => q.id === id)
    if (!src) return
    const now = new Date().toISOString()
    const q: Quote = {
      ...structuredClone(toRaw(src)),
      id: uid(),
      number: s.settings.nextNumber++,
      status: 'draft',
      createdAt: now,
      updatedAt: now,
      approval: undefined,
      options: src.options.map(cloneOption),
    }
    s.quotes.unshift(q)
    return q
  }

  /**
   * Turn a quote's options into a reusable template. Extras are matched back
   * to pricebook items by name, since templates store pricebook ids.
   */
  function saveAsTemplate(q: Quote, name: string): Template {
    const t: Template = {
      id: uid(),
      name,
      category: 'Custom',
      options: q.options.map(cloneOption),
      addOnIds: q.addOns
        .map((a) => s.catalog.find((c) => c.name === a.name)?.id)
        .filter((x): x is string => !!x),
    }
    s.templates.push(t)
    return t
  }

  /** Options in templates and draft quotes that use this pricebook item. */
  function usesOf(c: CatalogItem) {
    const hit = (o: QuoteOption) => o.items.some((li) => linksTo(li, c))
    return {
      templates: s.templates.filter((t) => t.options.some(hit)),
      drafts: s.quotes.filter((q) => q.status === 'draft' && q.options.some(hit)),
    }
  }

  /**
   * Push a pricebook item's current details into every template and draft
   * quote using it. With dryRun, changes nothing and just counts the options
   * that are out of date.
   */
  function syncCatalogItem(c: CatalogItem, dryRun = false) {
    const { templates, drafts } = usesOf(c)
    let changed = 0
    for (const o of [...templates, ...drafts].flatMap((x) => x.options)) {
      const before = JSON.stringify([o.items, o.warranty])
      const target = dryRun ? structuredClone(toRaw(o)) : o
      let used = false
      for (const li of target.items) if (linksTo(li, c)) { refreshLine(li, c); used = true }
      if (used && c.warranty) target.warranty = c.warranty
      if (JSON.stringify([target.items, target.warranty]) !== before) changed++
    }
    return { changed, templates: templates.length, drafts: drafts.length }
  }

  function exportAll() {
    return JSON.stringify({ app: 'quote-master', v: 1, exportedAt: new Date().toISOString(), ...toRaw(s) }, null, 2)
  }

  function importAll(json: string) {
    const d = JSON.parse(json)
    if (d.app !== 'quote-master') throw new Error('Not a Quote Master backup file')
    s.quotes = d.quotes ?? []
    s.templates = d.templates ?? []
    s.catalog = d.catalog ?? []
    // Assign in place: pages hold a reference to the settings object.
    Object.assign(s.settings, seedSettings(), d.settings)
  }

  function resetTemplates() {
    s.catalog = seedCatalog()
    s.templates = seedTemplates(s.catalog)
  }

  return { state: s, newQuote, duplicateQuote, saveAsTemplate, usesOf, syncCatalogItem, exportAll, importAll, resetTemplates, addOnFromCatalog }
}
