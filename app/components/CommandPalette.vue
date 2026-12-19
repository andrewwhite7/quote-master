<script setup lang="ts">
// Global search (#139). Desktop/tablet: a centered command palette (Raycast /
// 1Password pattern: search on top, grouped rows, keyboard). Phones: a
// full-screen sheet (Notion / Linktree: search + Cancel, grouped results).
// Visual language stays SquatchFlow: Inter, surface, hairline, 44px rows.
import { flattenHits, isTypingTarget, rememberCustomerHit, searchEntities, withActionGroups, type RememberedCustomer, type SearchHit } from '~/utils/globalSearch'
import { filteredEmptyCopy } from '~/utils/emptyState'

const { open, show, hide } = useCommandPalette()
const { state } = useStore()
const { can } = useSession()
const router = useRouter()

const query = ref('')
const activeId = ref('')
const lastCustomer = ref<RememberedCustomer | null>(null)
const input = ref<HTMLInputElement>()
const phone = ref(false)
const list = ref<HTMLElement>()

const source = computed(() => ({
  customers: Array.isArray(state.customers) ? state.customers : [],
  quotes: Array.isArray(state.quotes) ? state.quotes : [],
  jobs: Array.isArray(state.jobs) ? state.jobs : [],
  invoices: Array.isArray(state.invoices) ? state.invoices : [],
  revenue: can.revenue,
}))

// Entity rows depend only on the query and store data. Actions read the
// remembered customer, so highlighting a row cannot rebuild entity hits.
const entityGroups = computed(() => searchEntities(source.value, query.value))
const groups = computed(() => withActionGroups(entityGroups.value, query.value, lastCustomer.value))
const hits = computed(() => flattenHits(groups.value))
const paletteEmpty = computed(() => filteredEmptyCopy({
  query: query.value,
  noun: can.revenue ? 'customers, quotes, jobs, or invoices' : 'customers, quotes, or jobs',
  hasFilters: false,
}))

watch(hits, (rows) => {
  if (!rows.length) { activeId.value = ''; return }
  if (!rows.some((h) => h.id === activeId.value)) activeId.value = rows[0]!.id
})

watch([hits, activeId], () => {
  const active = hits.value.find((h) => h.id === activeId.value) ?? null
  const next = rememberCustomerHit(lastCustomer.value, active)
  if (next?.id === lastCustomer.value?.id && next?.title === lastCustomer.value?.title) return
  lastCustomer.value = next
})

watch(query, () => { lastCustomer.value = null }, { flush: 'sync' })

function applyPhone() {
  phone.value = window.matchMedia('(max-width: 767px)').matches
}

function onGlobalKey(e: KeyboardEvent) {
  if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey) && !e.altKey) {
    if (isTypingTarget(e.target) && !open.value) return
    e.preventDefault()
    if (open.value) hide()
    else show()
    return
  }
  if (!open.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    hide()
  }
}

function move(delta: number) {
  const rows = hits.value
  if (!rows.length) return
  const i = Math.max(0, rows.findIndex((h) => h.id === activeId.value))
  const next = rows[(i + delta + rows.length) % rows.length]!
  activeId.value = next.id
  nextTick(() => {
    list.value?.querySelector(`[data-hit="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' })
  })
}

function go(hit: SearchHit) {
  hide()
  void router.push(hit.to)
}

function onPaletteKey(e: KeyboardEvent) {
  if (e.key === 'ArrowDown') { e.preventDefault(); move(1) }
  else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1) }
  else if (e.key === 'Enter') {
    e.preventDefault()
    const hit = hits.value.find((h) => h.id === activeId.value) ?? hits.value[0]
    if (hit) go(hit)
  }
}

watch(open, async (on) => {
  if (!on) {
    query.value = ''
    activeId.value = ''
    lastCustomer.value = null
    return
  }
  await nextTick()
  input.value?.focus()
})

onMounted(() => {
  applyPhone()
  window.addEventListener('resize', applyPhone)
  window.addEventListener('keydown', onGlobalKey)
})
onUnmounted(() => {
  window.removeEventListener('resize', applyPhone)
  window.removeEventListener('keydown', onGlobalKey)
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="cp-root no-print"
      :class="{ phone }"
      data-testid="command-palette"
    >
      <button type="button" class="cp-backdrop" aria-label="Close search" @click="hide" />
      <div
        class="cp-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cp-title"
        @keydown="onPaletteKey"
      >
        <h2 id="cp-title" class="sr-only">Search</h2>
        <div class="cp-head">
          <label class="cp-field">
            <UIcon name="i-lucide-search" class="size-5 cp-ico" />
            <input
              ref="input"
              v-model="query"
              type="search"
              enterkeyhint="go"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              :placeholder="can.revenue ? 'Search customers, quotes, jobs, invoices' : 'Search customers, quotes, jobs'"
              aria-autocomplete="list"
              aria-controls="cp-list"
              :aria-activedescendant="activeId ? `cp-${activeId}` : undefined"
            >
          </label>
          <button type="button" class="cp-cancel" @click="hide">{{ phone ? 'Cancel' : 'Esc' }}</button>
        </div>

        <div id="cp-list" ref="list" class="cp-list" role="listbox" aria-label="Search results">
          <EmptyState v-if="query.trim() && !hits.length" compact :icon="paletteEmpty.icon" :title="paletteEmpty.title">
            {{ paletteEmpty.body }}
            <template #action>
              <UButton size="xl" color="neutral" variant="outline" @click="query = ''">{{ paletteEmpty.actionLabel }}</UButton>
            </template>
          </EmptyState>
          <section v-for="g in groups" :key="g.id" class="cp-group">
            <h3 class="cp-label">{{ g.label }}</h3>
            <button
              v-for="hit in g.hits"
              :id="`cp-${hit.id}`"
              :key="hit.id"
              type="button"
              class="cp-row"
              :class="{ on: hit.id === activeId }"
              role="option"
              :aria-selected="hit.id === activeId"
              :data-hit="hit.id"
              @mouseenter="activeId = hit.id"
              @click="go(hit)"
            >
              <span class="cp-ball"><UIcon :name="hit.icon" class="size-5" /></span>
              <span class="cp-copy">
                <strong>{{ hit.title }}</strong>
                <span class="cp-meta">{{ hit.meta }}</span>
              </span>
              <UIcon name="i-lucide-chevron-right" class="size-5 cp-chev" />
            </button>
          </section>
        </div>
        <p v-if="!phone" class="cp-foot">↑↓ to move · Enter to open · Esc to close</p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.sr-only {
  position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px;
  overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;
}
.cp-root { position: fixed; inset: 0; z-index: 60; }
.cp-backdrop {
  position: absolute; inset: 0; border: 0; padding: 0;
  background: rgb(15 23 42 / .45);
}
.cp-panel {
  position: relative; z-index: 1;
  display: flex; flex-direction: column; min-width: 0;
  background: var(--color-surface); color: var(--ink);
  box-shadow: var(--qm-shadow-lg, 0 16px 40px rgb(15 23 42 / .18));
}
.cp-root:not(.phone) .cp-panel {
  width: min(560px, calc(100vw - 32px));
  max-height: min(640px, calc(100vh - 80px));
  margin: 12vh auto 0;
  border: 1px solid var(--line);
  border-radius: 24px;
  overflow: hidden;
}
.cp-root.phone .cp-panel {
  position: absolute; inset: 0;
  padding-top: var(--safe-top);
  padding-bottom: var(--safe-bottom);
  border-radius: 0;
}
.cp-head {
  display: flex; align-items: center; gap: 8px;
  padding: 12px 12px 8px; min-width: 0;
}
.cp-field {
  flex: 1; min-width: 0; min-height: 48px;
  display: flex; align-items: center; gap: 8px;
  padding: 0 12px; border-radius: 12px;
  background: var(--bg); border: 1px solid var(--line);
}
.cp-field input {
  flex: 1; min-width: 0; min-height: 44px; border: 0; background: transparent;
  font: inherit; font-size: 16px; color: var(--ink); outline: none;
}
.cp-ico { flex: 0 0 auto; color: var(--ink-3); }
.cp-cancel {
  flex: 0 0 auto; min-height: 44px; min-width: 44px; padding: 0 10px;
  border: 0; background: transparent; color: var(--blue); font-weight: 700;
}
.cp-list { flex: 1; min-height: 0; overflow: auto; padding: 4px 8px 12px; }
.cp-group { margin-bottom: 8px; }
.cp-label {
  margin: 8px 8px 4px; font-size: var(--qm-text-sm); font-weight: 600;
  color: var(--ink-3);
}
.cp-row {
  display: flex; align-items: center; gap: 12px; width: 100%;
  min-height: 52px; padding: 8px 10px; border: 0; border-radius: 12px;
  background: transparent; color: inherit; text-align: left;
}
.cp-row.on, .cp-row:hover { background: var(--navy-soft); }
.cp-row:focus-visible { outline: 3px solid var(--ui-primary); outline-offset: 2px; }
.cp-ball {
  flex: 0 0 36px; height: 36px; border-radius: 10px;
  display: grid; place-items: center;
  background: var(--navy-soft); color: var(--ui-primary);
}
.cp-copy { flex: 1; min-width: 0; display: grid; gap: 2px; }
.cp-copy strong, .cp-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cp-copy strong { font-size: var(--text-body); font-weight: 600; }
.cp-meta { font-size: var(--qm-text-sm); color: var(--ink-3); font-weight: 500; }
.cp-chev { flex: 0 0 auto; color: var(--ink-3); }
.cp-empty { margin: 20px 12px; color: var(--ink-3); font-weight: 500; }
.cp-foot {
  margin: 0; padding: 8px 16px 12px; border-top: 1px solid var(--line);
  font-size: var(--qm-text-xs); font-weight: 600; color: var(--ink-3);
}
@media (prefers-reduced-motion: reduce) {
  .cp-row { transition: none; }
}
</style>
