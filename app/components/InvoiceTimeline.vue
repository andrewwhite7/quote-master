<script setup lang="ts">
import { dayKey } from '~/utils/jobs'
import type { Invoice } from '~/utils/types'
import { invoiceEventTime, invoiceTimeline } from '~/utils/invoiceTimeline'

defineProps<{ invoice: Invoice, quickBill?: boolean }>()
const companyZone = useCompanyTimeZone()
</script>

<template>
  <section aria-label="Invoice timeline" data-testid="invoice-timeline">
    <div class="section-title">Invoice timeline</div>
    <ol class="card">
      <li v-for="(event, index) in invoiceTimeline(invoice, quickBill)" :key="index" class="list-row flex-wrap">
        <strong class="timeline-label">{{ event.label }}</strong>
        <time class="muted tabular" :datetime="event.dateOnly ? dayKey(new Date(event.at)) : event.at">{{ invoiceEventTime(event.at, event.dateOnly, companyZone) }}</time>
      </li>
    </ol>
  </section>
</template>

<style scoped>
ol.card { list-style: none; padding: 0; margin: 0 0 8px; min-width: 0; }
li.list-row { flex-wrap: wrap; align-items: baseline; row-gap: 4px; min-width: 0; }
.timeline-label { min-width: 0; flex: 1 1 12rem; overflow-wrap: anywhere; word-break: break-word; }
time { margin-left: auto; min-width: 0; white-space: normal; overflow-wrap: anywhere; text-align: right; }
@media (max-width: 430px) {
  ol.card { margin-bottom: 16px; }
}
</style>
