<script setup lang="ts">
import type { SupabaseClient } from '@supabase/supabase-js'
import { parseHcpCustomers, type HcpCustomersResult } from '~/utils/hcpImport/customers'

interface Summary {
  added: number
  matched: number
  skipped: number
  token: string
  batch: string | null
}

const db: SupabaseClient = useSupabaseClient()
const { sync } = useStore()
const parsed = shallowRef<HcpCustomersResult>()
const summary = ref<Summary>()
const busy = ref(false)
const error = ref('')

async function run(token?: string) {
  const file = parsed.value!
  const result = await db.rpc('import_hcp_customers', { records: file.customers, preview_token: token ?? null })
  if (result.error) throw result.error
  const counts = result.data as Summary
  counts.skipped += file.warnings.filter(w => w.code === 'empty-row').length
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
  if (summary.value?.batch) await sync.run()
}
</script>

<template>
  <h2 class="sec">Import from Housecall Pro</h2>
  <UCard class="overflow-visible">
    <div class="space-y-3 text-sm">
      <h3 class="font-semibold">Customers</h3>
      <p>In Housecall Pro, choose Customers → Actions → Export. Upload the CSV from your email to preview it.</p>
      <input type="file" accept=".csv,text/csv" aria-label="Housecall Pro customers CSV" class="w-full file:mr-3 file:rounded-md file:bg-elevated file:p-3" :disabled="busy" @change="upload">
      <p v-if="error" role="alert" class="text-error">{{ error }}</p>
      <p v-if="parsed?.unknownColumns?.length">Unrecognized columns (ignored) — {{ parsed.unknownColumns.join(', ') }}</p>
      <ul v-if="parsed?.warnings.length" class="max-h-40 overflow-auto text-warning">
        <li v-for="w in parsed.warnings" :key="w.row + w.code">{{ w.message }}</li>
      </ul>
      <div aria-live="polite">
        <p v-if="busy">Checking customers…</p>
        <template v-else-if="summary">
          <p class="font-semibold">{{ summary.added }} new · {{ summary.matched }} matched · {{ summary.skipped }} skipped</p>
          <template v-if="summary.batch">
            <p v-if="summary.added" class="break-all">Import complete. Keep this batch ID for undo through support — {{ summary.batch }}</p>
            <p v-else>No new customers were added.</p>
            <UButton to="/customers" class="mt-3">View customers</UButton>
          </template>
          <template v-else>
            <p>We match by HCP customer ID, then by normalized phone or email, including repeats in this file. Matches stay unchanged. Rows without an ID, phone or email are skipped.</p>
          </template>
        </template>
      </div>
      <div v-if="summary && !summary.batch && !busy" class="confirm-footer bg-default py-2">
        <UButton @click="confirmImport">Confirm import</UButton>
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
