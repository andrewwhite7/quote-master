<script setup lang="ts">
// "Nothing here yet": an icon, what this screen is for, and the one action
// that fills it.
defineProps<{ icon: string, title: string }>()
</script>

<template>
  <div class="card empty-state">
    <span class="es-ico"><UIcon :name="icon" class="size-7" /></span>
    <h2>{{ title }}</h2>
    <p class="muted"><slot /></p>
    <slot name="action" />
  </div>
</template>

<style scoped>
.empty-state { text-align: center; padding: 36px 20px 28px; margin-top: 14px; }
.es-ico { width: 56px; height: 56px; margin: 0 auto 14px; border-radius: var(--qm-radius-lg); display: grid; place-items: center; background: var(--navy-soft); color: var(--ui-primary); }
.empty-state h2 { font-size: var(--qm-text-xl); margin: 0 0 6px; }
.empty-state p { margin: 0 auto 18px; max-width: 36ch; }
</style>
