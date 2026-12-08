<script setup lang="ts">
// Fixed 52px time column for Jobs and Today rows (#147). Start time bold, end
// time muted under it, "Any time" when there is no window. Free-text windows
// ("Morning", "After 3 PM") wrap at a smaller size instead of overflowing.
import { splitWindow } from '~/utils/jobs'

const props = defineProps<{ window?: string }>()
const parts = computed(() => (props.window ? splitWindow(props.window) : null))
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
.when { flex: 0 0 52px; width: 52px; min-width: 0; overflow: hidden; display: grid; gap: 2px; line-height: 1.15; font-size: var(--qm-text-sm); white-space: nowrap; }
.t-start { font-weight: 700; color: var(--ink); }
.t-end, .t-any { font-weight: 500; color: var(--ink-3); }
.t-any, .t-free { font-size: var(--qm-text-xs); white-space: normal; overflow-wrap: anywhere; }
</style>
