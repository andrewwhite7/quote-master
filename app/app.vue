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
    <NuxtLayout>
      <NuxtPage :page-key="(route) => pageKeyFor(storeGen, route)" />
    </NuxtLayout>
  </UApp>
</template>

<script setup lang="ts">
import { pageKeyFor } from '~/utils/pageKey'
import { otherTab } from '~/utils/tabLock'
import { currentSync, syncNotice, syncNoticeSticky, storeFailed, storeGen } from '~/composables/useStore'
const { session } = useSession()
// The session lands before the store does, so the palette (which calls
// useStore() when it mounts) waits for the store. Otherwise sign-in logs
// "useStore() called before sign-in".
const hasStore = computed(() => { void storeGen.value; return !!currentSync() })
const reachError = computed(() => session.reachError)
const reload = () => location.reload()
const appToast = useAppToast()
watch(syncNotice, (message) => {
  if (!message) return
  appToast.show(message, undefined, syncNoticeSticky.value ? 0 : undefined)
  syncNoticeSticky.value = false
  syncNotice.value = ''
})
// Toasts sit just above whichever bottom bar is showing, and above the sync
// chip while that chip is up (--syncchip-h is 0 when it is hidden). The tab
// bar publishes --tabbar-h. The quote editor's Send / Present bar and the
// job / invoice money bar each publish --actionbar-h (only one is on screen).
const toaster = {
  // Evict the previous toast immediately, even during its exit animation.
  max: 1,
  position: 'bottom-center' as const,
  ui: { viewport: 'bottom-[calc(max(var(--tabbar-h,0px)_+_var(--actionbar-h,0px),var(--safe-bottom,0px))_+_var(--syncchip-h,0px)_+_16px)]' },
}
</script>

<style scoped>
.store-failed { display: grid; gap: 12px; padding: 32px 20px; max-width: 480px; margin: 0 auto; }
.store-failed button { min-height: 48px; border-radius: var(--qm-radius-lg); font-weight: 700; background: var(--ui-primary); color: var(--ui-bg); }
</style>
