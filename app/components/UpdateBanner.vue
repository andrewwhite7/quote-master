<script setup lang="ts">
const updateReady = useState('updateReady', () => false)
const route = useRoute()
// Never interrupt a customer mid-presentation or on a shared link.
const hidden = computed(() => route.path.endsWith('/present') || route.path === '/view' || route.path.startsWith('/pay/') || route.path === '/sms-privacy')

const { $applyUpdate } = useNuxtApp()
const update = () => ($applyUpdate as () => Promise<void>)()

// Sits in the page flow (sticky while scrolling) so it doesn't cover the title,
// Save, or a row underneath. Pages stick their top bars below this height.
const bar = ref<HTMLElement>()
const shown = computed(() => updateReady.value && !hidden.value)
useBarHeight(bar, '--update-h')
</script>

<template>
  <div v-if="shown" ref="bar" class="upd-bar no-print">
    <button class="upd" @click="update">
      <span class="dot" />
      <span><strong>New version ready.</strong> Tap to update</span>
    </button>
  </div>
</template>

<style scoped>
.upd-bar {
  position: sticky; top: 0; z-index: 40;
  display: flex; justify-content: center;
  padding: 8px 12px 0;
  box-sizing: border-box; width: 100%;
}
.upd {
  display: flex; align-items: center; justify-content: center; gap: 10px;
  max-width: 100%; min-height: 44px; padding: 8px 18px;
  border: 0; border-radius: var(--radius-full); background: var(--navy); color: var(--color-on-primary); font-size: var(--text-body);
  box-shadow: var(--qm-shadow-lg); text-align: center; line-height: 1.3;
}
.dot { width: 9px; height: 9px; flex: 0 0 9px; border-radius: 50%; background: var(--color-success-on-dark); box-shadow: 0 0 0 4px rgba(94, 234, 212, .25); }
</style>
