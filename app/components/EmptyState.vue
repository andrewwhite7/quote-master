<script setup lang="ts">
// "Nothing here yet": an icon, what this screen is for, and the one action
// that fills it. Compact is for pickers and search sheets.
withDefaults(defineProps<{ icon: string, title: string, compact?: boolean }>(), { compact: false })
</script>

<template>
  <div class="card empty-state" :class="{ compact }" role="status">
    <span class="es-ico" aria-hidden="true"><UIcon :name="icon" :class="compact ? 'size-6' : 'size-7'" /></span>
    <h2 class="es-title">{{ title }}</h2>
    <p v-if="$slots.default" class="es-copy"><slot /></p>
    <div v-if="$slots.action" class="es-act"><slot name="action" /></div>
  </div>
</template>

<style scoped>
.empty-state {
  text-align: center;
  padding: 36px 20px 28px;
  margin-top: 14px;
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.empty-state.compact {
  padding: 20px 12px 16px;
  margin-top: 8px;
  box-shadow: none;
}
.es-ico {
  width: 56px;
  height: 56px;
  margin: 0 auto 14px;
  border-radius: var(--qm-radius-lg);
  display: grid;
  place-items: center;
  background: var(--navy-soft);
  color: var(--ui-primary);
}
.compact .es-ico {
  width: 48px;
  height: 48px;
  margin-bottom: 10px;
}
.es-title {
  font-size: var(--qm-text-xl);
  font-weight: 700;
  margin: 0 0 6px;
  color: var(--ink);
  overflow-wrap: anywhere;
}
.compact .es-title { font-size: var(--qm-text-lg, 18px); }
.es-copy {
  margin: 0 auto 18px;
  max-width: 36ch;
  color: var(--ink-2);
  overflow-wrap: anywhere;
}
.compact .es-copy { margin-bottom: 12px; }
.es-act {
  display: flex;
  justify-content: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}
.es-act :deep(a),
.es-act :deep(button) {
  min-height: 44px;
  min-width: 44px;
  max-width: 100%;
}
</style>
