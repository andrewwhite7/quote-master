<script setup lang="ts">
// A status as color + icon + word (docs/DESIGN-SYSTEM.md 4.2), from the one
// table in utils/status.ts, so it never relies on color alone.
import type { StatusStyle } from '~/utils/status'

defineProps<{ status: StatusStyle, size?: 'sm' | 'md' | 'lg' }>()
</script>

<template>
  <UBadge :color="status.color" variant="subtle" :size="size ?? 'md'" :icon="status.icon" class="status-badge">{{ status.label }}</UBadge>
</template>

<style scoped>
.status-badge { white-space: nowrap; font-weight: 600; max-width: 100%; }
.status-badge :deep(*) { max-width: 100%; }
/* Dark mode: icon + word only, no tint and no ring (issue #146). */
html.dark .status-badge { background: transparent; box-shadow: none; }
</style>
