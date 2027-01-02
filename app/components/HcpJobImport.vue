<script setup lang="ts">
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseHcpJobs, type HcpJobsResult } from '~/utils/hcpImport/jobs'
import { formatCompanyDateTime } from '../../shared/utils/companyTime'

interface Summary {
  toImport: number
  duplicates: number
  matched: number
  created: number
  skipped: number
  token: string
  batch: string | null
}

interface BatchRow {
  batch: string
  imported_at: string
  jobs: number
}

const db: SupabaseClient = useSupabaseClient()
const { sync } = useStore()
const parsed = shallowRef<HcpJobsResult>()
const summary = ref<Summary>()
const batches = ref<BatchRow[]>([])
const busy = ref(false)
const error = ref('')
const skippedUndo = ref<{ id: string, name?: string, reason: string }[]>([])

async function loadBatches() {
  const result = await db.rpc('hcp_job_batches')
  if (!result.error) batches.value = (result.data ?? []) as BatchRow[]
}

async function run(token?: string) {
  const result = await db.rpc('import_hcp_jobs', { records: parsed.value!.jobs, preview_token: token ?? null })
  if (result.error) throw result.error
  summary.value = result.data as Summary
}

const { fileInput, notice, resetFile, cancelPreview, selectedFile } = useHcpImportFile(() => {
  summary.value = undefined
  parsed.value = undefined
  error.value = ''
  skippedUndo.value = []
})

async function upload(event: Event) {
  const file = selectedFile(event)
  if (!file) return
  if (!/\.csv$/i.test(file.name)) {
    error.value = 'Choose a .csv file exported from Housecall Pro.'
    return
  }
  busy.value = true
  try {
    const preview = parseHcpJobs(await file.text())
    parsed.value = preview
    if (!preview.jobs.length) {
      error.value = preview.skippedOpen
        ? 'No completed jobs found. Open and canceled jobs are never imported.'
        : 'No jobs found. Check your CSV headers.'
      return
    }
    await sync.run()
    if (sync.status.pending) {
      error.value = 'Sync your pending changes before importing. Then choose the file again.'
      return
    }
    await run()
  } catch {
    error.value = 'Could not preview jobs. Check your connection and owner access, then choose the CSV again.'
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
    await loadBatches()
  }
}

async function undoBatch(batch: string) {
  if (!batch || busy.value) return
  if (!window.confirm('Undo this import? This removes the imported jobs and any customers it created. Jobs edited since import are kept.')) return
  busy.value = true
  error.value = ''
  try {
    const result = await db.rpc('undo_hcp_jobs', { batch })
    if (result.error) throw result.error
    const out = result.data as { removed: number, kept: number, customersRemoved: number, skipped?: { id: string, name?: string, reason: string }[] }
    const keptRows = out.skipped ?? []
    notice.value = `Import undone. ${out.removed} jobs removed${out.kept ? `, ${out.kept} edited jobs kept` : ''}, ${out.customersRemoved} customers removed.`
    skippedUndo.value = keptRows
    summary.value = undefined
    parsed.value = undefined
    await sync.run()
    await loadBatches()
  } catch {
    error.value = 'Could not undo this import. Try again.'
  } finally {
    busy.value = false
  }
}

const companyZone = useCompanyTimeZone()
const when = (iso: string) => formatCompanyDateTime(iso, companyZone.value)

onMounted(() => { void loadBatches() })
</script>

<template>
  <UCard class="mt-4 overflow-visible">
    <div class="space-y-3 text-sm">
      <h3 class="font-semibold">Completed job history</h3>
      <p>In Housecall Pro, choose Jobs → Actions → Export and upload the CSV here. Only completed jobs are imported, as history. Nothing is sent to customers, and no invoices or payments are created.</p>
      <input
        ref="fileInput" type="file" accept=".csv,text/csv" aria-label="Housecall Pro jobs CSV"
        class="w-full min-h-11 file:mr-3 file:min-h-11 file:rounded-md file:bg-elevated file:px-3"
        :disabled="busy" @click="resetFile" @change="upload"
      >
      <p v-if="error" role="alert" class="text-error">{{ error }}</p>
      <p v-if="notice" role="status">{{ notice }}</p>
      <ul v-if="skippedUndo.length" class="max-h-40 overflow-auto">
        <li v-for="row in skippedUndo" :key="row.id">Kept {{ row.name || row.id }} · {{ row.reason }}</li>
      </ul>
      <p v-if="parsed?.unknownColumns?.length">Unrecognized columns (ignored) — {{ parsed.unknownColumns.join(', ') }}</p>
      <ul v-if="parsed?.warnings.length" class="max-h-40 overflow-auto text-warning">
        <li v-for="w in parsed.warnings" :key="w.row + w.code">{{ w.message }}</li>
      </ul>
      <div aria-live="polite">
        <p v-if="busy">Checking jobs…</p>
        <template v-else-if="summary">
          <p class="font-semibold">
            {{ summary.toImport }} to import · {{ summary.duplicates }} already imported · {{ summary.skipped }} skipped<template v-if="parsed?.skippedOpen"> · {{ parsed.skippedOpen }} open or canceled</template>
          </p>
          <p>{{ summary.matched }} matched to existing customers · {{ summary.created }} new customers will be added</p>
          <template v-if="summary.batch">
            <p v-if="summary.toImport">Import complete. You can undo it below.</p>
            <p v-else>No new jobs were added.</p>
            <UButton to="/customers" class="mt-3 min-h-11">View customers</UButton>
          </template>
          <p v-else>Jobs match by HCP job number, or by customer, date and total. Customers match by HCP ID, email, phone, then an exact name.</p>
        </template>
      </div>
      <div v-if="summary && !summary.batch && !busy" class="confirm-footer flex flex-wrap gap-2 bg-default py-2">
        <UButton color="neutral" variant="outline" class="min-h-11" @click="cancelPreview">Cancel</UButton>
        <UButton v-if="summary.toImport" class="min-h-11" @click="confirmImport">Confirm import</UButton>
      </div>
      <div v-if="batches.length" class="space-y-2">
        <h4 class="font-semibold">Recent imports</h4>
        <div v-for="b in batches" :key="b.batch" class="flex flex-wrap items-center justify-between gap-2">
          <span>{{ when(b.imported_at) }} · {{ b.jobs }} jobs</span>
          <UButton color="neutral" variant="outline" class="min-h-11" :disabled="busy" @click="undoBatch(b.batch)">Undo import</UButton>
        </div>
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
