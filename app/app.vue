<template>
  <OtherTab v-if="otherTab" />
  <UApp v-else :toaster="toaster">
    <UpdateBanner />
    <SyncChip />
    <NuxtLayout>
      <NuxtPage :page-key="(route) => pageKeyFor(storeGen, route)" />
    </NuxtLayout>
  </UApp>
</template>

<script setup lang="ts">
import { pageKeyFor } from '~/utils/pageKey'
import { otherTab } from '~/utils/tabLock'
import { syncNotice, syncNoticeSticky, storeGen } from '~/composables/useStore'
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
  position: 'bottom-center' as const,
  ui: { viewport: 'bottom-[calc(max(var(--tabbar-h,0px)_+_var(--actionbar-h,0px),var(--safe-bottom,0px))_+_var(--syncchip-h,0px)_+_16px)]' },
}
</script>
