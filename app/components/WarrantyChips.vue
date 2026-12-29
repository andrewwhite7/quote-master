<script setup lang="ts">
// One chip per covered component on a warranty record: "Springs · Lifetime",
// "Rollers · to Dec 2028", "Cables · Expired Jun 2026" — color + icon + word
// from the one status table, like every other status in the app.
import type { WarrantyComponent, WarrantyRecord } from '~/utils/types'
import { WARRANTY_STATUS, type StatusStyle } from '~/utils/status'
import { componentStatus, WARRANTY_CATEGORY_LABEL } from '~/utils/warranty'
import { fromDayKey } from '~/utils/jobs'

const props = defineProps<{ record: WarrantyRecord, includeSuperseded?: boolean }>()

const monthYear = (key: string) => fromDayKey(key).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })

const chips = computed<Array<{ key: string, style: StatusStyle }>>(() => {
  const out: Array<{ key: string, style: StatusStyle }> = []
  for (const c of props.record.components as WarrantyComponent[]) {
    const st = componentStatus(c, undefined, props.record)
    if (st === 'superseded' && !props.includeSuperseded) continue
    const cat = WARRANTY_CATEGORY_LABEL[c.category]
    let text = cat
    if (st === 'lifetime') text = `${cat} · Lifetime`
    else if ((st === 'covered' || st === 'expiring') && c.expiresAt) text = `${cat} · to ${monthYear(c.expiresAt)}`
    else if (st === 'expired' && c.expiresAt) text = `${cat} · Expired ${monthYear(c.expiresAt)}`
    else if (st === 'none') text = `${cat} · No warranty`
    else if (st === 'manufacturer') text = `${cat} · Manufacturer`
    else if (st === 'superseded') text = `${cat} · Replaced`
    else if (st === 'voided') text = `${cat} · Voided`
    out.push({ key: c.key, style: { ...WARRANTY_STATUS[st], label: text } })
  }
  if (props.record.voidedAt) out.unshift({ key: '__voided', style: WARRANTY_STATUS.voided })
  return out
})
</script>

<template>
  <span class="wchips">
    <StatusBadge v-for="chip in chips" :key="chip.key" :status="chip.style" />
  </span>
</template>

<style scoped>
.wchips { display: inline-flex; flex-wrap: wrap; gap: 4px; }
</style>
