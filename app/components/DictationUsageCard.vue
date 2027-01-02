<script setup lang="ts">
// Monthly dictation usage for owners and admins. The first $5 each month is
// included; anything beyond is added to the next subscription invoice.
interface Month { month: string, requests: number, minutes: number, costUsd: number, includedUsd: number, overageCents: number, billed: boolean }

const { session } = useSession()
const api = useApi()
const months = ref<Month[]>([])
const ready = ref(false)
const failed = ref(false)

const label = (m: string) => new Date(`${m}T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const money = (n: number) => `$${n.toFixed(2)}`

async function load() {
  const orgId = session.member?.orgId
  if (!orgId || session.member?.role === 'tech') { ready.value = true; return }
  try {
    months.value = (await api<{ months: Month[] }>(`/api/billing/transcription-usage?orgId=${orgId}`, 'GET')).months
  } catch {
    failed.value = true
  } finally {
    ready.value = true
  }
}
onMounted(load)
</script>

<template>
  <UCard data-testid="dictation-usage">
    <p class="text-sm text-muted">Dictation is included up to $5 of use per month. Use beyond that is added to your next subscription invoice at cost.</p>
    <p v-if="!ready" class="mt-2 text-sm text-muted" role="status">Loading dictation usage…</p>
    <p v-else-if="failed" class="mt-2 text-sm font-semibold text-error" role="alert">Dictation usage isn’t available right now.</p>
    <p v-else-if="!months.length" class="mt-2 text-sm text-muted">No dictation used yet.</p>
    <ul v-else class="mt-3 grid gap-2">
      <li v-for="m in months" :key="m.month" class="flex flex-wrap items-baseline justify-between gap-x-3 text-sm" :data-testid="`dictation-usage-${m.month}`">
        <span class="font-semibold">{{ label(m.month) }}</span>
        <span class="text-muted">
          {{ m.minutes }} min · {{ money(m.costUsd) }} of {{ money(m.includedUsd) }}
          <template v-if="m.overageCents > 0"> · {{ money(m.overageCents / 100) }} over{{ m.billed ? ' (billed)' : '' }}</template>
        </span>
      </li>
    </ul>
  </UCard>
</template>
