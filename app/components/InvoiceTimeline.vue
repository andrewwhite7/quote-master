<script setup lang="ts">
import type { Invoice } from '~/utils/types'
import { invoiceTimeline } from '~/utils/invoiceTimeline'

defineProps<{ invoice: Invoice }>()
</script>

<template>
  <section aria-label="Invoice timeline" data-testid="invoice-timeline">
    <div class="section-title">Invoice timeline</div>
    <ol class="card">
      <li v-for="(event, index) in invoiceTimeline(invoice)" :key="index" class="list-row flex-wrap">
        <span class="grow"><strong>{{ event.label }}</strong><span v-if="event.channel"> · {{ event.channel }}</span></span>
        <time class="muted tabular" :datetime="event.at">{{ new Date(event.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }}</time>
      </li>
    </ol>
  </section>
</template>
