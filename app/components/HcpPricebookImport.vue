<script setup lang="ts">
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseHcpPricebook, type HcpPricebookResult } from '~/utils/hcpImport/pricebook'
import { formatCompanyDateTime } from '../../shared/utils/companyTime'

interface Summary {
  added: number
  updated: number
  unchanged: number
  skipped: number
  wrote: number
  token: string
  batch: string | null
  applied?: AppliedRow[]
  confirmed: boolean
  undone?: boolean
  removed?: number
  restored?: number
  skippedRows?: { id: string, name?: string, reason: string }[]
}

interface AppliedRow {
  id: string
  name?: string
  description?: string | null
  priceCents?: number | string | null
  deleted?: boolean
}

interface BatchRow {
  batch: string
  at: string
  items: number
}

const db: SupabaseClient = useSupabaseClient()
const { state, sync } = useStore()
const parsed = shallowRef<HcpPricebookResult>()
const summary = ref<Summary>()
const batches = ref<BatchRow[]>([])
const busy = ref(false)
const error = ref('')

function adopt(rows: AppliedRow[] | undefined) {
  const kept: string[] = []
  for (const row of rows ?? []) {
    const i = state.catalog.findIndex((c) => c.id === row.id)
    if (row.deleted) {
      if (i >= 0) state.catalog.splice(i, 1)
      continue
    }
    if (i < 0 || row.priceCents == null || row.priceCents === '') continue
    const item = state.catalog[i]!
    if (row.name) item.name = row.name
    item.price = Number(row.priceCents) / 100
    if (row.description) item.description = row.description
    else delete item.description
    kept.push(row.id)
  }
  sync.keepCatalog(kept)
}

async function loadBatches() {
  const result = await db.rpc('list_hcp_pricebook_batches')
  if (!result.error) batches.value = (result.data ?? []) as BatchRow[]
}

const companyZone = useCompanyTimeZone()
function when(at: string) {
  const stamp = formatCompanyDateTime(at, companyZone.value)
  return stamp || 'Recent import'
}

async function run(token?: string) {
  const file = parsed.value!
  const result = await db.rpc('import_hcp_pricebook', { records: file.items, preview_token: token ?? null })
  if (result.error) throw result.error
  const counts = result.data as Summary
  counts.skipped += file.skipped
  counts.confirmed = !!token
  summary.value = counts
}

const { fileInput, notice, resetFile, cancelPreview, selectedFile } = useHcpImportFile(() => {
  summary.value = undefined
  parsed.value = undefined
  error.value = ''
})

async function upload(event: Event) {
  const file = selectedFile(event)
  if (!file) return
  if (!/\.csv$/i.test(file.name)) {
    error.value = 'Choose a .csv file exported from Housecall Pro. Spreadsheet files (.xlsx) need to be saved as CSV first.'
    return
  }
  busy.value = true
  try {
    const preview = parseHcpPricebook(await file.text())
    if (!preview.items.length) {
      error.value = 'No price book items found. Check your CSV headers.'
      return
    }
    parsed.value = preview
    await sync.run()
    if (sync.status.pending) {
      error.value = 'Sync your pending changes before importing. Then choose the file again.'
      return
    }
    await run()
  } catch {
    error.value = 'Could not preview the price book. Check your connection and owner access, then choose the CSV again.'
  } finally {
    busy.value = false
  }
}

async function confirmImport() {
  if (!summary.value || busy.value || summary.value.confirmed) return
  busy.value = true
  try {
    await run(summary.value.token)
  } catch {
    summary.value = undefined
    error.value = 'Could not verify the import. Choose the file again for a fresh preview.'
  } finally {
    busy.value = false
  }
  if (summary.value?.confirmed) {
    adopt(summary.value.applied)
    await sync.run()
    await loadBatches()
  }
}

async function undoBatch(batch: string) {
  if (!batch || busy.value) return
  if (!window.confirm('Undo this import? This removes added items and restores updated items. Items edited since import are skipped.')) return
  busy.value = true
  error.value = ''
  try {
    const result = await db.rpc('undo_hcp_pricebook', { batch })
    if (result.error) throw result.error
    const outcome = result.data as { removed: number, restored: number, applied?: AppliedRow[], skipped?: { id: string, name?: string, reason: string }[] }
    adopt(outcome.applied)
    const skippedRows = outcome.skipped ?? []
    notice.value = `Import undone. ${outcome.removed} removed, ${outcome.restored} restored${skippedRows.length ? `, ${skippedRows.length} edited items kept` : ''}.`
    if (summary.value?.batch === batch) {
      summary.value = { ...summary.value, undone: true, removed: outcome.removed, restored: outcome.restored, skippedRows }
    }
    await sync.run()
    await loadBatches()
  } catch {
    error.value = 'Could not undo this import. Try again from Recent imports.'
  } finally {
    busy.value = false
  }
}

onMounted(() => { void loadBatches() })
</script>

<template>
  <UCard class="mt-4 overflow-visible">
    <div class="space-y-3 text-sm">
      <h3 class="font-semibold">Price book</h3>
      <p>In Housecall Pro, export your price book and upload the CSV here. You will see a preview before anything is saved.</p>
      <input
        ref="fileInput" type="file" accept=".csv,text/csv" aria-label="Housecall Pro price book CSV"
        class="w-full min-h-11 file:mr-3 file:min-h-11 file:rounded-md file:bg-elevated file:px-3"
        :disabled="busy" @click="resetFile" @change="upload"
      >
      <p v-if="error" role="alert" class="text-error">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <ul v-if="summary?.skippedRows?.length" class="max-h-40 overflow-auto">
        <li v-for="row in summary.skippedRows" :key="row.id">Kept {{ row.name || row.id }} · {{ row.reason }}</li>
      </ul>
      <p v-if="parsed?.unknownColumns?.length">Unrecognized columns (ignored) — {{ parsed.unknownColumns.join(', ') }}</p>
      <ul v-if="parsed?.warnings.length" class="max-h-40 overflow-auto text-warning">
        <li v-for="(w, i) in parsed.warnings" :key="i">{{ w }}</li>
      </ul>
      <div aria-live="polite">
        <p v-if="busy">Checking the price book…</p>
        <template v-else-if="summary">
          <p class="font-semibold">{{ summary.added }} new · {{ summary.updated }} will update · {{ summary.unchanged }} unchanged · {{ summary.skipped }} skipped</p>
          <template v-if="summary.undone">
            <p>Import undone. {{ summary.removed }} removed, {{ summary.restored }} restored.</p>
            <UButton to="/pricebook" class="mt-3 min-h-11">View price book</UButton>
          </template>
          <template v-else-if="summary.confirmed">
            <p v-if="summary.wrote" class="break-all">Import complete. Prices were copied exactly. Keep this batch ID to undo — {{ summary.batch }}</p>
            <p v-else>No price book items were changed.</p>
            <div class="mt-3 flex flex-wrap gap-2">
              <UButton to="/template-drafts?run=1" class="min-h-11">Draft templates from this import</UButton>
              <UButton v-if="summary.wrote && summary.batch" class="min-h-11" @click="undoBatch(summary.batch)">Undo this import</UButton>
              <UButton to="/pricebook" class="min-h-11">View price book</UButton>
            </div>
          </template>
          <template v-else>
            <p>We match the Housecall Pro id (the uuid column), then the SKU. A match updates the name, description, and price only when they differ. If a saved item has a SKU but no Housecall id, a later file fills that id in. Prices are copied exactly and are never rounded. Items you typed in, and the starter price book, are not matched, so the same name can show up twice. A re-import does not create a duplicate.</p>
          </template>
        </template>
      </div>
      <div v-if="batches.length" class="space-y-2 border-t border-default pt-3">
        <h4 class="font-semibold">Recent imports</h4>
        <div v-for="b in batches" :key="b.batch" class="flex flex-wrap items-center gap-2">
          <span class="min-w-0 flex-1">{{ when(b.at) }} · {{ b.items }} {{ b.items === 1 ? 'item' : 'items' }} still linked to this import</span>
          <UButton class="min-h-11" :disabled="busy" :aria-label="`Undo price book batch ${b.batch}`" @click="undoBatch(b.batch)">Undo</UButton>
        </div>
      </div>
      <div v-if="summary && !summary.confirmed && !busy" class="confirm-footer flex flex-wrap gap-2 bg-default py-2">
        <UButton color="neutral" variant="outline" class="min-h-11" @click="cancelPreview">Cancel</UButton>
        <UButton class="min-h-11" @click="confirmImport">Confirm price book import</UButton>
      </div>
    </div>
  </UCard>
</template>

<style scoped>
@media (max-width: 1023px) {
  .confirm-footer {
    position: sticky;
    bottom: var(--tabbar-h, calc(var(--safe-bottom) + var(--tabbar)));
    z-index: 24;
  }
}
</style>
