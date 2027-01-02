<template>
  <OtherTab v-if="otherTab" />
  <main v-else-if="reachError && !session.member" class="store-failed" role="alert" data-testid="host-unreachable">
    <h1>Can’t reach SquatchFlow</h1>
    <p>Check your connection and try again. Nothing saved on this device was deleted.</p>
    <button type="button" @click="reload">Try again</button>
  </main>
  <main v-else-if="storeFailed" class="store-failed" role="alert">
    <h1>This device's saved data couldn't be opened</h1>
    <p>Nothing was deleted. Your edits are still on this device. Try again, and if it keeps happening, tell your admin.</p>
    <button type="button" @click="reload">Try again</button>
  </main>
  <UApp v-else :toaster="toaster">
    <UpdateBanner />
    <SyncChip />
    <CommandPalette v-if="session.member && hasStore" />
    <main v-if="waitingForStore" class="store-failed" role="status" data-testid="store-loading">
      <p>Loading…</p>
    </main>
    <NuxtLayout v-else>
      <NuxtPage :page-key="(route) => pageKeyFor(storeGen, route)" />
    </NuxtLayout>
  </UApp>
</template>

<script setup lang="ts">
import { pageKeyFor } from '~/utils/pageKey'
import { otherTab } from '~/utils/tabLock'
import { currentSync, syncNotice, syncNoticeAction, syncNoticeSticky, storeFailed, storeGen } from '~/composables/useStore'
const { session } = useSession()
const route = useRoute()
// The session lands before the store does, so the palette (which calls
// useStore() when it mounts) waits for the store. Otherwise sign-in logs
// "useStore() called before sign-in".
const hasStore = computed(() => { void storeGen.value; return !!currentSync() })
const STORE_FREE = ['/login', '/signup', '/confirm', '/onboarding', '/billing', '/privacy', '/sms-privacy']
const waitingForStore = computed(() => {
  if (!session.member || hasStore.value) return false
  const path = route.path
  if (STORE_FREE.some((p) => path === p || path.startsWith(`${p}/`))) return false
  if (path.startsWith('/view') || path.startsWith('/pay/') || path.startsWith('/s/') || path.startsWith('/c/')) return false
  return true
})
const reachError = computed(() => session.reachError)
const reload = () => location.reload()
const appToast = useAppToast()
watch(syncNotice, (message) => {
  if (!message) return
  const action = syncNoticeAction.value
  if (action) appToast.show(message, action, 0)
  else appToast.show(message, { kind: 'notice', ms: syncNoticeSticky.value ? 0 : undefined })
  syncNoticeSticky.value = false
  syncNoticeAction.value = null
  syncNotice.value = ''
})
// Toasts sit at the top, below the sticky top bar, so they stay off bottom
// action rows (invoice deposit Remove, Record payment, tab bar, sync chip).
const toaster = {
  // Evict the previous toast immediately, even during its exit animation.
  max: 1,
  position: 'top-center' as const,
  ui: { viewport: 'app-toast-viewport top-[calc(var(--safe-top,0px)_+_var(--update-h,0px)_+_72px)]' },
}
</script>

<style scoped>
.store-failed { display: grid; gap: 12px; padding: 32px 20px; max-width: 480px; margin: 0 auto; }
.store-failed button { min-height: 48px; border-radius: var(--qm-radius-lg); font-weight: 700; background: var(--ui-primary); color: var(--ui-bg); }
</style>
