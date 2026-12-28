<script setup lang="ts">
// Fixed 76px time rail for Jobs and Today rows. Start time bold, AM/PM or end
// time muted under it, "Any time" when there is no window. Free-text windows
// ("Morning", "After 3 PM") wrap at a smaller size instead of overflowing.
import { timeRail } from '~/utils/jobs'

const props = defineProps<{ window?: string }>()
const parts = computed(() => (props.window ? timeRail(props.window) : null))
</script>

<template>
  <span class="when tabular">
    <template v-if="parts">
      <span class="t-start" :class="{ 't-free': parts.free }">{{ parts.start }}</span>
      <span v-if="parts.end" class="t-end">{{ parts.end }}</span>
    </template>
    <span v-else class="t-any">Any time</span>
  </span>
</template>

<style scoped>
.when {
  flex: 0 0 76px; width: 76px; min-width: 0; overflow: hidden;
  display: grid; gap: 2px; line-height: 1.15; font-size: 13px;
  font-variant-numeric: tabular-nums; white-space: nowrap;
}
.t-start { font-weight: 700; color: var(--sf-ink, var(--ink)); }
.t-end, .t-any { font-weight: 500; color: var(--sf-ink-3, var(--ink-3)); }
.t-any, .t-free { font-size: 12px; white-space: normal; overflow-wrap: anywhere; }
</style>
