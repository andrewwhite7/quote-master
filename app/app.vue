<template>
  <OtherTab v-if="otherTab" />
  <UApp v-else :toaster="toaster">
    <UpdateBanner />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
  </UApp>
</template>

<script setup lang="ts">
import { otherTab } from '~/utils/tabLock'
// Toasts sit just above whichever bottom bar is showing (the tab bar, or the
// quote editor's Send / Present bar); both publish their height.
const toaster = {
  position: 'bottom-center' as const,
  ui: { viewport: 'bottom-[calc(var(--tabbar-h,0px)+var(--actionbar-h,0px)+16px)]' },
}
</script>
