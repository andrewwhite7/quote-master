import { reactive, watch, toRaw } from 'vue'
import type { AddOn, CatalogItem, Quote, QuoteOption, Settings, Template } from '~/utils/types'
import { uid, cloneOption, lineFromCatalog, linksTo, refreshLine } from '~/utils/helpers'
import { seedCatalog, seedSettings, seedTemplates } from '~/utils/seed'
import { Sync } from '~/utils/sync'
import type { Membership } from './useSession'

// The app reads and writes a local copy of the company's data (localStorage,
// one key per collection, per company), so everything is instant and works
// offline. utils/sync.ts keeps it in step with the database.

interface State {
  quotes: Quote[]
  templates: Template[]
  catalog: CatalogItem[]
  settings: Settings
}

const COLLECTIONS = ['quotes', 'templates', 'catalog', 'settings'] as const
/** Keys used before sign-in existed. Adopted by the first company signed into on this device. */
const LEGACY = { quotes: 'qm.quotes', templates: 'qm.templates', catalog: 'qm.catalog', settings: 'qm.settings' }

let state: State | null = null
let sync: Sync | null = null
let currentOrg = ''
const stops: Array<() => void> = []

const keyFor = (org: string, k: string) => `qm.${org}.${k}`

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

/** Set up (or switch to) the local store and sync for a company. Called after sign-in. */
export function initStore(m: Membership) {
  if (state && currentOrg === m.orgId) return
  closeStore()
  currentOrg = m.orgId
  const k = (c: string) => keyFor(m.orgId, c)

  // Data made on this device before sign-in moves into the first company.
  if (!localStorage.getItem(k('quotes')) && localStorage.getItem(LEGACY.quotes) !== null) {
    for (const c of COLLECTIONS) {
      const v = localStorage.getItem(LEGACY[c])
      if (v !== null) localStorage.setItem(k(c), v)
      localStorage.removeItem(LEGACY[c])
    }
  }

  const s = reactive<State>({
    quotes: read<Quote[]>(k('quotes')) ?? [],
    templates: read<Template[]>(k('templates')) ?? [],
    catalog: read<CatalogItem[]>(k('catalog')) ?? [],
    settings: { ...seedSettings(), ...(read<Settings>(k('settings')) ?? {}) },
  })
  state = s

  migrateWarranties(s)

  const canManage = m.role === 'owner' || m.role === 'admin'
  sync = new Sync(useSupabaseClient(), m.orgId, canManage, s, k('sync'), () => {
    s.catalog = seedCatalog()
    s.templates = seedTemplates(s.catalog)
  })

  for (const c of COLLECTIONS) {
    let t: ReturnType<typeof setTimeout> | undefined
    const save = () => localStorage.setItem(k(c), JSON.stringify(toRaw(s[c])))
    stops.push(watch(() => s[c], () => {
      clearTimeout(t)
      t = setTimeout(save, 250)
      sync?.changed()
    }, { deep: true, immediate: true }))
    // Flush pending writes if the app is backgrounded or closed mid-edit.
    addEventListener('pagehide', save)
    stops.push(() => removeEventListener('pagehide', save))
  }

  // Pull other devices' changes: now, when the app comes back on screen, when
  // signal returns, and every minute while open.
  const kick = () => { if (document.visibilityState === 'visible') sync?.run() }
  document.addEventListener('visibilitychange', kick)
  addEventListener('online', kick)
  const every = setInterval(kick, 60_000)
  stops.push(() => {
    document.removeEventListener('visibilitychange', kick)
    removeEventListener('online', kick)
    clearInterval(every)
  })
  sync.run()

  // Ask the browser not to evict our data under storage pressure.
  navigator.storage?.persist?.()
}

/** Stop syncing (sign-out). With wipe, removes this company's data from the device. */
export function closeStore(wipe = false) {
  stops.splice(0).forEach((f) => f())
  if (wipe && currentOrg) {
    for (const key of Object.keys(localStorage)) if (key.startsWith(`qm.${currentOrg}.`)) localStorage.removeItem(key)
  }
  state = null
  sync = null
  currentOrg = ''
}

/** One-time cleanup for data made before options had a warranty field. */
function migrateWarranties(s: State) {
  const editable = [...s.templates.flatMap((t) => t.options), ...s.quotes.filter((q) => q.status === 'draft').flatMap((q) => q.options)]
  for (const o of editable) {
    if (o.warranty !== undefined) continue
    const i = o.features.findIndex((f) => /\bwarrant/i.test(f))
    o.warranty = i >= 0 ? o.features.splice(i, 1)[0] : ''
  }
}

const addOnFromCatalog = (c: CatalogItem, variantId?: string): AddOn => {
  const { name, description, price, cost } = lineFromCatalog(c, variantId)
  return { id: uid(), name, description, price, cost, selected: false }
}

export function useStore() {
  if (!state || !sync) throw new Error('useStore() called before sign-in')
  const s = state
  const syncer = sync

  function newQuote(templateId?: string): Quote {
    const tpl = s.templates.find((t) => t.id === templateId)
    const now = new Date().toISOString()
    const q: Quote = {
      id: uid(),
      // A proposal; the server keeps it if free, otherwise assigns the next one.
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

  /**
   * Remove a quote from the app. In the database it's only marked deleted, so
   * it can be restored from Recently deleted. Returns an undo function.
   */
  function deleteQuote(id: string) {
    const i = s.quotes.findIndex((q) => q.id === id)
    if (i < 0) return () => {}
    const [removed] = s.quotes.splice(i, 1)
    return () => {
      if (!s.quotes.some((q) => q.id === id)) s.quotes.splice(Math.min(i, s.quotes.length), 0, removed!)
    }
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

  /** Restore a backup. Adds/replaces by id; never removes what's already there. */
  function importAll(json: string) {
    const d = JSON.parse(json)
    if (d.app !== 'quote-master') throw new Error('Not a Quote Master backup file')
    const mergeIn = <T extends { id: string }>(list: T[], incoming: T[] = []) => {
      for (const x of incoming) {
        const i = list.findIndex((y) => y.id === x.id)
        if (i >= 0) list.splice(i, 1, x)
        else list.push(x)
      }
    }
    mergeIn(s.quotes, d.quotes)
    mergeIn(s.templates, d.templates)
    mergeIn(s.catalog, d.catalog)
    // Assign in place: pages hold a reference to the settings object.
    const { nextNumber: _n, ...rest } = d.settings ?? {}
    Object.assign(s.settings, rest)
  }

  function resetTemplates() {
    s.catalog = seedCatalog()
    s.templates = seedTemplates(s.catalog)
  }

  return {
    state: s,
    sync: syncer,
    newQuote, duplicateQuote, deleteQuote, saveAsTemplate, usesOf, syncCatalogItem,
    exportAll, importAll, resetTemplates, addOnFromCatalog,
  }
}
