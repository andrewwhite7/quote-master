<script setup lang="ts">
import type { SupabaseClient } from '@supabase/supabase-js'
import { draftEvidenceLines } from '~/utils/draftEvidence'
import { appendPick, catalogChoices, filterChoices } from '~/utils/draftPick'
import { catalogPrice, money } from '~/utils/helpers'

interface DraftLine {
  id: string
  catalogId: string
  variantId?: string
  name: string
  description?: string
  qty: number
  price: number
  cost?: number
}
interface DraftOption {
  id: string
  tier: string
  name: string
  tagline?: string
  badge?: string
  features?: string[]
  items: DraftLine[]
}
interface DraftRow {
  id: string
  template: {
    name: string
    category: string
    options: DraftOption[]
    addOnIds: string[]
  }
  evidence: {
    note?: string
    items?: { id: string, name: string, price: number }[]
    jobs?: { id: string, itemIds: string[] }[]
    quotes?: {
      acceptedTogether?: number
      sentTogether?: number
      pickedTier?: string
      pickedCount?: number
    }
  }
}

const db: SupabaseClient = useSupabaseClient()
const { state, sync } = useStore()
const { can, session } = useSession()
const api = useApi()
const route = useRoute()
const router = useRouter()
if (!can.manage) await navigateTo('/')

const drafts = ref<DraftRow[]>([])
const pickQuery = ref('')
const loaded = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const saved = ref<{ id: string, name: string }[]>([])

function errText(err: unknown) {
  if (err instanceof Error) return err.message
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string') return err.message
  return ''
}

function knownMessage(text: string) {
  if (text.includes('match a price book item') || text.includes('price doesn’t match') || text.includes('price doesn\'t match')) {
    return 'A line’s price doesn’t match the price book. Prices are copied from your items and can’t be changed here.'
  }
  if (text.includes('120 characters')) return 'Give the draft a name (120 characters or fewer).'
  if (text.includes('at least one priced')) return 'A draft needs at least one item from the price book.'
  if (text.includes('not found') || text.includes('already finished')) return 'That draft is no longer waiting for review.'
  if (text.includes('owners and admins') || text.includes('not on this team')) return text
  if (text.includes('Import a price book') || text.includes('aren’t configured') || text.includes('paused for this company') || text.includes('Couldn’t draft') || text.includes('Could not')) return text
  return ''
}

async function load() {
  error.value = ''
  const orgId = session.member?.orgId
  if (!orgId) { loaded.value = true; return }
  const { data, error: readError } = await db.from('template_drafts')
    .select('id, template, evidence')
    .eq('org_id', orgId)
    .eq('status', 'pending')
    .order('created_at')
  if (readError) {
    error.value = 'Could not load draft templates.'
    loaded.value = true
    return
  }
  drafts.value = (data ?? []) as DraftRow[]
  loaded.value = true
}

const pickChoices = computed(() => filterChoices(catalogChoices(state.catalog), pickQuery.value))
const addOnPickChoices = computed(() => {
  const needle = pickQuery.value.trim().toLowerCase()
  return state.catalog
    .filter(item => !needle || item.name.toLowerCase().includes(needle))
    .map(item => ({ key: item.id, label: item.name }))
})

/** Which price-book menu is open. */
const openMenu = ref('')

function toggleMenu(id: string) {
  openMenu.value = openMenu.value === id ? '' : id
}

function addOnPrice(draft: DraftRow, id: string) {
  const item = state.catalog.find(item => item.id === id)
  if (item) return catalogPrice(item)

  const found = draft.evidence.items?.find(item => item.id === id)
  return typeof found?.price === 'number' ? money(found.price) : ''
}

function evidenceLines(draft: DraftRow): string[] {
  return draftEvidenceLines(draft.evidence)
}

function payload(draft: DraftRow) {
  return {
    name: draft.template.name.trim(),
    category: draft.template.category.trim(),
    addOnIds: [...draft.template.addOnIds],
    options: draft.template.options
      .map(option => ({
        id: option.id,
        tier: option.tier.trim(),
        name: option.name.trim(),
        tagline: (option.tagline ?? '').trim(),
        badge: option.badge ?? '',
        features: Array.isArray(option.features) ? option.features : [],
        items: option.items.map(line => ({
          id: line.id,
          catalogId: line.catalogId,
          ...(line.variantId ? { variantId: line.variantId } : {}),
          name: line.name,
          ...(line.description ? { description: line.description } : {}),
          qty: Math.min(99, Math.max(1, Math.trunc(Number(line.qty) || 1))),
          price: line.price,
          ...(line.cost !== undefined ? { cost: line.cost } : {}),
        })),
      }))
      .filter(option => option.items.length > 0),
  }
}

function removeLine(draft: DraftRow, option: DraftOption, index: number) {
  option.items.splice(index, 1)
  if (!option.items.length) draft.template.options = draft.template.options.filter(item => item !== option)
}

function addLine(option: DraftOption, key: string) {
  appendPick(option.items, state.catalog, key, crypto.randomUUID())
}

function addOn(draft: DraftRow, id: string) {
  if (!id || draft.template.addOnIds.includes(id)) return
  if (!state.catalog.some(entry => entry.id === id)) return
  draft.template.addOnIds.push(id)
}

async function draftFromBook() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await api<{ created: number }>('/api/template-drafts', 'POST', { orgId: session.member?.orgId })
    if (!result.created) notice.value = 'No template pattern stood out from the imported items.'
    await load()
  } catch (err) {
    error.value = knownMessage(errText(err)) || 'Could not draft templates. Try again.'
  } finally {
    busy.value = false
  }
}

async function save(draft: DraftRow) {
  if (busy.value) return
  const body = payload(draft)
  if (!body.name || !body.options.length) {
    error.value = 'A draft needs a name and at least one item from the price book.'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const { data, error: saveError } = await db.rpc('save_template_draft', { p_id: draft.id, p_template: body })
    if (saveError) throw saveError
    const templateId = (data as { templateId?: string } | null)?.templateId
    drafts.value = drafts.value.filter(item => item.id !== draft.id)
    if (templateId) saved.value.push({ id: templateId, name: body.name })
    notice.value = `Saved “${body.name}” as a template.`
    try { await sync.run() } catch { /* the row is saved; the next sync picks it up */ }
  } catch (err) {
    error.value = knownMessage(errText(err)) || 'Could not save this draft.'
  } finally {
    busy.value = false
  }
}

async function discard(draft: DraftRow) {
  if (busy.value) return
  if (!confirm(`Discard “${draft.template.name || 'this draft'}”? It will not be added to your templates.`)) return
  busy.value = true
  error.value = ''
  try {
    const { error: dropError } = await db.rpc('discard_template_draft', { p_id: draft.id })
    if (dropError) throw dropError
    drafts.value = drafts.value.filter(item => item.id !== draft.id)
    notice.value = 'Draft discarded. It was not added to your templates.'
  } catch (err) {
    error.value = knownMessage(errText(err)) || 'Could not discard this draft.'
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await load()
  if (route.query.run === '1') {
    await router.replace({ path: '/template-drafts' })
    await draftFromBook()
  }
})
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <p><NuxtLink to="/settings#draft-templates" class="back-link">Settings</NuxtLink></p>
    <h1 class="large-title">Draft templates</h1>
    <p class="lede">
      These are drafts from your imported price book and from quotes this company has sent or had approved.
      Nothing here is a live template until you save it.
      Each price is copied from the price book.
    </p>
    <UButton size="xl" class="min-h-11" :disabled="busy" @click="draftFromBook">Draft templates</UButton>
    <p v-if="error" role="alert" class="msg bad">{{ error }}</p>
    <p v-if="notice" role="status" class="msg">{{ notice }}</p>
    <p v-for="item in saved" :key="item.id">
      <NuxtLink :to="`/templates/${item.id}`">Open {{ item.name }}</NuxtLink>
    </p>

    <p v-if="!loaded || busy" aria-live="polite">{{ busy ? 'Working…' : 'Loading drafts…' }}</p>
    <EmptyState v-else-if="!drafts.length" icon="i-lucide-files" title="No drafts waiting">
      Import a price book, or send a quote that uses price book items, then draft templates. Live templates are unchanged until you save one.
    </EmptyState>

    <article v-for="draft in drafts" :key="draft.id" class="card pad draft">
      <h2 class="draft-title">{{ draft.template.name || 'Untitled draft' }}</h2>
      <label class="field"><span>Filter price book</span><input v-model="pickQuery" class="input" aria-label="Filter price book"></label>
      <div class="grid2">
        <label class="field"><span>Template name</span><input v-model="draft.template.name" class="input" maxlength="120"></label>
        <label class="field"><span>Category</span><input v-model="draft.template.category" class="input" maxlength="80"></label>
      </div>
      <p v-if="draft.evidence.note" class="note">{{ draft.evidence.note }}</p>

      <section v-for="option in draft.template.options" :key="option.id" class="option">
        <div class="grid2">
          <label class="field"><span>Tier</span><input v-model="option.tier" class="input" maxlength="40"></label>
          <label class="field"><span>Option name</span><input v-model="option.name" class="input" maxlength="120"></label>
        </div>
        <ul class="lines">
          <li v-for="(line, index) in option.items" :key="line.id">
            <span class="grow">
              <strong>{{ line.name }}</strong>
              <span class="sub">Price {{ money(line.price) }}</span>
            </span>
            <label class="qty"><span class="sr-only">Quantity for {{ line.name }}</span>
              <input v-model.number="line.qty" class="input" type="number" min="1" max="99" inputmode="numeric" aria-label="Quantity">
            </label>
            <UButton size="xl" class="min-h-11" color="neutral" variant="outline" @click="removeLine(draft, option, index)">Remove</UButton>
          </li>
        </ul>
        <div class="field">
          <span>Add an item from the price book</span>
          <button type="button" class="input pick-trigger" aria-label="Add an item from the price book" aria-haspopup="listbox" :aria-expanded="openMenu === `line-${option.id}`" @click="toggleMenu(`line-${option.id}`)">Choose an item</button>
          <ul v-if="openMenu === `line-${option.id}`" class="pick-menu" role="listbox" aria-label="Add an item from the price book">
            <li v-for="choice in pickChoices" :key="choice.key">
              <button type="button" class="pick-option" role="option" @click="addLine(option, choice.key)">{{ choice.label }}</button>
            </li>
            <li v-if="!pickChoices.length" class="pick-empty">No matching items</li>
          </ul>
        </div>
      </section>

      <section v-if="draft.template.addOnIds.length || state.catalog.length" class="option">
        <h2>Add-ons</h2>
        <ul class="lines">
          <li v-for="id in draft.template.addOnIds" :key="id">
            <span class="grow">
              <strong>{{ draft.evidence.items?.find(item => item.id === id)?.name || state.catalog.find(item => item.id === id)?.name || 'Price book item' }}</strong>
              <span v-if="addOnPrice(draft, id)" class="sub">Price {{ addOnPrice(draft, id) }}</span>
            </span>
            <UButton size="xl" class="min-h-11" color="neutral" variant="outline" @click="draft.template.addOnIds = draft.template.addOnIds.filter(item => item !== id)">Remove add-on</UButton>
          </li>
        </ul>
        <div class="field">
          <span>Add an add-on from the price book</span>
          <button type="button" class="input pick-trigger" aria-label="Add an add-on from the price book" aria-haspopup="listbox" :aria-expanded="openMenu === `add-${draft.id}`" @click="toggleMenu(`add-${draft.id}`)">Choose an item</button>
          <ul v-if="openMenu === `add-${draft.id}`" class="pick-menu" role="listbox" aria-label="Add an add-on from the price book">
            <li v-for="choice in addOnPickChoices" :key="choice.key">
              <button type="button" class="pick-option" role="option" @click="addOn(draft, choice.key)">{{ choice.label }}</button>
            </li>
            <li v-if="!addOnPickChoices.length" class="pick-empty">No matching items</li>
          </ul>
        </div>
      </section>

      <section class="evidence">
        <h2>Built from these items</h2>
        <ul>
          <li v-for="item in draft.evidence.items ?? []" :key="item.id">{{ item.name }} · {{ money(item.price) }}</li>
        </ul>
        <p v-for="line in evidenceLines(draft)" :key="line">{{ line }}</p>
      </section>

      <div class="actions">
        <UButton size="xl" class="min-h-11" :disabled="busy" @click="save(draft)">Save as template</UButton>
        <UButton size="xl" class="min-h-11" color="neutral" variant="outline" :disabled="busy" @click="discard(draft)">Discard draft</UButton>
      </div>
    </article>
  </div>
</template>

<style scoped>
.back-link { display: inline-flex; align-items: center; min-height: 44px; font-weight: 600; }
.lede, .note { margin: 8px 0 14px; }
.msg { font-weight: 600; margin: 12px 0; }
.msg.bad { color: var(--color-error, #b91c1c); }
.draft { margin-top: 16px; }
.draft-title { margin: 0 0 12px; overflow-wrap: anywhere; }
.option, .evidence { margin-top: 14px; }
.option h2, .evidence h2 { font-size: 1rem; margin: 0 0 8px; }
.lines { list-style: none; margin: 0; padding: 0; }
.lines li { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
.grow { flex: 1 1 180px; min-width: 0; overflow-wrap: anywhere; }
.sub { display: block; color: var(--ink-2); font-size: var(--qm-text-sm); }
.qty { flex: 0 0 88px; }
.qty .input { min-height: 44px; }
.evidence ul { margin: 0; padding-left: 1.1rem; }
.evidence li { overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.pick-trigger { text-align: left; cursor: pointer; }
.pick-menu { list-style: none; margin: 6px 0 0; padding: 0; max-height: 240px; overflow: auto; border: 1px solid var(--line); border-radius: var(--qm-radius-md); background: var(--color-surface); }
.pick-option { display: flex; align-items: center; width: 100%; min-height: 44px; padding: 8px 12px; text-align: left; background: transparent; border: 0; border-bottom: 1px solid var(--line); font: inherit; cursor: pointer; }
.pick-menu li:last-child .pick-option { border-bottom: 0; }
.pick-empty { padding: 12px; color: var(--ink-2); }
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
</style>
