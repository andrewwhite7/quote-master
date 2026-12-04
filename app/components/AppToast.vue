<script setup lang="ts">
const { toast, hide } = useAppToast()
function act() {
  toast.action?.run()
  hide()
}
</script>

<template>
  <Transition name="t">
    <div v-if="toast.text" :key="toast.id" class="app-toast no-print" role="status">
      <span>{{ toast.text }}</span>
      <button v-if="toast.action" class="act" @click="act">{{ toast.action.label }}</button>
    </div>
  </Transition>
</template>

<style scoped>
.app-toast {
  position: fixed; left: 50%; transform: translateX(-50%); z-index: 80;
  bottom: calc(var(--safe-bottom) + var(--tabbar) + 18px);
  display: flex; align-items: center; gap: 14px; max-width: calc(100vw - 32px);
  background: var(--ink); color: var(--color-on-primary); padding: 6px 6px 6px 18px; min-height: 48px; border-radius: var(--qm-radius-lg);
  font-weight: 600; box-shadow: var(--qm-shadow-lg);
}
.app-toast:not(:has(.act)) { padding-right: 18px; }
.act { min-height: 44px; padding: 0 14px; border: 0; border-radius: var(--qm-radius-md); background: rgba(255, 255, 255, .14); color: var(--color-inverse-primary); font-weight: 700; font-size: var(--text-body); }
.t-enter-active, .t-leave-active { transition: opacity .2s, transform .2s; }
.t-enter-from, .t-leave-to { opacity: 0; transform: translate(-50%, 12px); }
</style>
