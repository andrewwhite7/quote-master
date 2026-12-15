<script setup lang="ts">
import type { Invoice } from '~/utils/types'
import { invoiceEventTime, invoiceTimeline } from '~/utils/invoiceTimeline'

defineProps<{ invoice: Invoice }>()
</script>

<template>
  <section aria-label="Invoice timeline" data-testid="invoice-timeline">
    <div class="section-title">Invoice timeline</div>
    <ol class="card">
      <li v-for="(event, index) in invoiceTimeline(invoice)" :key="index" class="list-row flex-wrap">
        <strong>{{ event.label }}</strong>
        <time class="muted tabular" :datetime="event.at">{{ invoiceEventTime(event.at) }}</time>
      </li>
    </ol>
  </section>
</template>

<style scoped>
ol.card { list-style: none; padding: 0; margin: 0; }
time { margin-left: auto; }
</style>
