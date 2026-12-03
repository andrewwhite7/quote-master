<script setup lang="ts">
const updateReady = useState('updateReady', () => false)
const route = useRoute()
// Never interrupt a customer mid-presentation or on a shared link.
const hidden = computed(() => route.path.endsWith('/present') || route.path === '/view' || route.path.startsWith('/pay/') || route.path === '/sms-privacy')

async function update() {
  // Let the service worker pick up any change to itself, drop the old app
  // shell (which would keep showing the previous build), then reload.
  try {
    const reg = await navigator.serviceWorker?.getRegistration()
    await reg?.update().catch(() => {})
    if ('caches' in window) for (const k of await caches.keys()) await caches.delete(k)
  } catch { /* reload anyway */ }
  location.reload()
}
</script>

<template>
  <button v-if="updateReady && !hidden" class="upd no-print" @click="update">
    <span class="dot" />
    <span><strong>New version ready.</strong> Tap to update</span>
  </button>
</template>

<style scoped>
.upd {
  position: fixed; z-index: 70; left: 50%; transform: translateX(-50%);
  top: calc(var(--safe-top) + 8px);
  display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 0 18px;
  border: 0; border-radius: var(--radius-full); background: var(--navy); color: var(--color-on-primary); font-size: var(--text-body);
  box-shadow: var(--shadow-lg); white-space: nowrap; animation: drop .25s ease;
}
.dot { width: 9px; height: 9px; border-radius: 50%; background: var(--color-success-on-dark); box-shadow: 0 0 0 4px rgba(94, 234, 212, .25); }
@keyframes drop { from { transform: translate(-50%, -20px); opacity: 0; } }
</style>
