<script setup lang="ts">
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseHcpCustomers, type HcpCustomersResult } from '~/utils/hcpImport/customers'

interface DuplicateRow {
  row?: number
  name?: string
  reason?: string
  key?: string
}

interface SkippedRow {
  id: string
  name?: string
  reason: string
}

interface Summary {
  added: number
  matched: number
  skipped: number
  token: string
  batch: string | null
  duplicates?: DuplicateRow[]
  possibleDuplicates?: DuplicateRow[]
}

interface LatestBatch {
  batch: string
  at: string
  customers: number
}

const db: SupabaseClient = useSupabaseClient()
const { sync } = useStore()
const parsed = shallowRef<HcpCustomersResult>()
const summary = ref<Summary>()
const latest = ref<LatestBatch | null>(null)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const skippedUndo = ref<SkippedRow[]>([])
const finished = ref(false)
const chosenFile = ref('')

async function loadLatest() {
  const result = await db.rpc('latest_hcp_customer_batch')
  if (!result.error) latest.value = (result.data as LatestBatch | null) ?? null
}

async function run(token?: string) {
  const file = parsed.value!
  const result = await db.rpc('import_hcp_customers', { records: file.customers, preview_token: token ?? null })
  if (result.error) throw result.error
  const counts = result.data as Summary
  counts.skipped += file.warnings.filter(w => w.code === 'empty-row').length
  summary.value = counts
  if (token) finished.value = true
}

function resetFileInput(event: Event) {
  // Clear on the next pick so choosing the same CSV again still fires change.
  // Leave the name in place after a preview so the control does not say "No file chosen".
  ;(event.target as HTMLInputElement).value = ''
}

async function upload(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  chosenFile.value = file.name
  summary.value = undefined
  parsed.value = undefined
  error.value = ''
  notice.value = ''
  skippedUndo.value = []
  finished.value = false
  if (!/\.csv$/i.test(file.name)) {
    error.value = 'Choose a .csv file exported from Housecall Pro.'
    return
  }
  busy.value = true
  try {
    const preview = parseHcpCustomers(await file.text())
    if (!preview.customers.length) {
      error.value = 'No customers found. Check your CSV headers.'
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
    error.value = 'Could not preview customers. Check your connection and owner access, then choose the CSV again.'
  } finally {
    busy.value = false
  }
}

async function confirmImport() {
  if (!summary.value || busy.value || summary.value.batch) return
  busy.value = true
  try {
    await run(summary.value.token)
  } catch {
    summary.value = undefined
    error.value = 'Could not verify the import. Choose the file again for a fresh preview.'
  } finally {
    busy.value = false
  }
  if (summary.value?.batch) {
    await sync.run()
    await loadLatest()
  }
}

async function undoLatest() {
  const batch = summary.value?.batch || latest.value?.batch
  if (!batch || busy.value) return
  if (!window.confirm('Undo this import? Customers from this batch are removed only if nobody has edited or linked them since. Edited or linked customers stay and are listed.')) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await db.rpc('undo_hcp_customers', { batch })
    if (result.error) throw result.error
    const out = result.data as { removed: number, skipped: SkippedRow[] }
    skippedUndo.value = out.skipped ?? []
    notice.value = `Import undone. ${out.removed} removed${skippedUndo.value.length ? `, ${skippedUndo.value.length} kept` : ''}.`
    if (summary.value?.batch === batch) summary.value = { ...summary.value, batch: null, added: 0 }
    await sync.run()
    await loadLatest()
  } catch {
    error.value = 'Could not undo this import. Try again.'
  } finally {
    busy.value = false
  }
}

const when = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'Recent import'
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

onMounted(() => { void loadLatest() })
</script>

<template>
  <UCard class="overflow-visible">
    <div class="space-y-3 text-sm">
      <h3 class="font-semibold">Customers</h3>
      <p>In Housecall Pro, choose Customers → Actions → Export. Upload the CSV from your email to preview it.</p>
      <input
        type="file" accept=".csv,text/csv" aria-label="Housecall Pro customers CSV"
        class="w-full min-h-11 file:mr-3 file:min-h-11 file:rounded-md file:bg-elevated file:px-3"
        :disabled="busy" @click="resetFileInput" @change="upload"
      >
      <p v-if="chosenFile" class="chosen-file">Chosen file: {{ chosenFile }}</p>
      <p v-if="error" role="alert" class="text-error">{{ error }}</p>
      <p v-if="notice">{{ notice }}</p>
      <p v-if="parsed?.unknownColumns?.length">Unrecognized columns (ignored) — {{ parsed.unknownColumns.join(', ') }}. Import can still continue.</p>
      <ul v-if="parsed?.warnings.length" class="import-scroll text-warning">
        <li v-for="(w, i) in parsed.warnings" :key="i">{{ w.message }}</li>
      </ul>
      <div v-if="summary?.duplicates?.length" class="import-scroll">
        <p class="font-semibold">Matched (not imported again) · {{ summary.matched }}</p>
        <ul>
          <li v-for="(d, i) in summary.duplicates" :key="i">
            Row {{ d.row }} · {{ d.name || 'Customer' }} · same {{ d.reason }}
          </li>
        </ul>
      </div>
      <div v-if="summary?.possibleDuplicates?.length" class="import-scroll">
        <p class="font-semibold">Possible duplicates (will still import)</p>
        <ul>
          <li v-for="(d, i) in summary.possibleDuplicates" :key="'p' + i">
            Row {{ d.row }} · {{ d.name || 'Customer' }} · shared home, work, or extra phone
          </li>
        </ul>
      </div>
      <div v-if="skippedUndo.length" class="import-scroll">
        <p class="font-semibold">Kept because they were edited or linked</p>
        <ul>
          <li v-for="row in skippedUndo" :key="row.id">{{ row.name || row.id }} · {{ row.reason }}</li>
        </ul>
      </div>
      <div aria-live="polite">
        <p v-if="busy">Checking customers…</p>
        <template v-else-if="summary">
          <p class="font-semibold">{{ summary.added }} new · {{ summary.matched }} matched · {{ summary.skipped }} skipped</p>
          <template v-if="summary.batch || finished">
            <p v-if="summary.added" class="break-all">Import complete. Keep this batch ID if you need it — {{ summary.batch }}</p>
            <p v-else>No new customers were added.</p>
            <div class="mt-3 flex flex-wrap gap-2">
              <UButton v-if="summary.added" class="min-h-11" @click="undoLatest">Undo this import</UButton>
              <UButton to="/customers" class="min-h-11">View customers</UButton>
            </div>
          </template>
          <template v-else>
            <p>We skip a row only when the HCP customer ID, email, or the same name and contact phone already exists, including repeats in this file. A shared phone with a different name is listed as a possible duplicate and still imported. Mobile is the contact phone when present; otherwise home, then work. Extra numbers are kept in notes.</p>
          </template>
        </template>
      </div>
      <div v-if="latest?.batch && !summary?.batch" class="space-y-2 border-t border-default pt-3">
        <h4 class="font-semibold">Most recent import</h4>
        <div class="flex flex-wrap items-center gap-2">
          <span class="min-w-0 flex-1">{{ when(latest.at) }} · {{ latest.customers }} {{ latest.customers === 1 ? 'customer' : 'customers' }} still linked to this import</span>
          <UButton class="min-h-11" :disabled="busy" @click="undoLatest">Undo this import</UButton>
        </div>
      </div>
      <div v-if="summary && !summary.batch && !finished && !busy" class="confirm-footer bg-default py-2">
        <UButton class="min-h-11" @click="confirmImport">Confirm import</UButton>
      </div>
    </div>
  </UCard>
</template>

<style scoped>
.chosen-file { overflow-wrap: anywhere; }
.import-scroll {
  max-height: 18rem;
  overflow: auto;
  padding-bottom: 0.75rem;
  scroll-padding-bottom: 0.75rem;
}
.import-scroll li { padding-block: 0.15rem; }
@media (max-width: 1023px) {
  .confirm-footer {
    position: sticky;
    bottom: var(--tabbar-h, calc(var(--safe-bottom) + var(--tabbar)));
    z-index: 24;
  }
}
</style>
