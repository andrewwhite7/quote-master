<script setup lang="ts">
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseHcpPricebook, type HcpPricebookResult } from '~/utils/hcpImport/pricebook'

interface Summary {
  added: number
  updated: number
  unchanged: number
  skipped: number
  wrote: number
  token: string
  batch: string | null
  confirmed: boolean
  undone?: boolean
  removed?: number
  restored?: number
}

const db: SupabaseClient = useSupabaseClient()
const { sync } = useStore()
const parsed = shallowRef<HcpPricebookResult>()
const summary = ref<Summary>()
const busy = ref(false)
const error = ref('')

async function run(token?: string) {
  const file = parsed.value!
  const result = await db.rpc('import_hcp_pricebook', { records: file.items, preview_token: token ?? null })
  if (result.error) throw result.error
  const counts = result.data as Summary
  counts.skipped += file.skipped
  counts.confirmed = !!token
  summary.value = counts
}

async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  summary.value = undefined
  parsed.value = undefined
  error.value = ''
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
  if (summary.value?.confirmed) await sync.run()
}

async function undoImport() {
  if (!summary.value?.batch || busy.value || summary.value.undone) return
  busy.value = true
  error.value = ''
  try {
    const result = await db.rpc('undo_hcp_pricebook', { batch: summary.value.batch })
    if (result.error) throw result.error
    const outcome = result.data as { removed: number, restored: number }
    summary.value = { ...summary.value, undone: true, removed: outcome.removed, restored: outcome.restored }
    await sync.run()
  } catch {
    error.value = 'Could not undo this import. Copy the batch ID and try again.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UCard class="mt-4 overflow-visible">
    <div class="space-y-3 text-sm">
      <h3 class="font-semibold">Price book</h3>
      <p>In Housecall Pro, export your price book and upload the CSV here. You will see a preview before anything is saved.</p>
      <input
        type="file" accept=".csv,text/csv" aria-label="Housecall Pro price book CSV"
        class="w-full min-h-11 file:mr-3 file:min-h-11 file:rounded-md file:bg-elevated file:px-3"
        :disabled="busy" @change="upload"
      >
      <p v-if="error" role="alert" class="text-error">{{ error }}</p>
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
              <UButton v-if="summary.wrote" class="min-h-11" @click="undoImport">Undo this import</UButton>
              <UButton to="/pricebook" class="min-h-11">View price book</UButton>
            </div>
          </template>
          <template v-else>
            <p>We match the Housecall Pro id (the uuid column), then the SKU. A match updates the name, description, and price only when they differ. If a saved item has a SKU but no Housecall id, a later file fills that id in. Prices are copied exactly and are never rounded. Items you typed in, and the starter price book, are not matched, so the same name can show up twice. A re-import does not create a duplicate.</p>
          </template>
        </template>
      </div>
      <div v-if="summary && !summary.confirmed && !busy" class="confirm-footer bg-default py-2">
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
