<template>
  <UApp :toaster="toaster">
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <UpdateBanner />
  </UApp>
</template>

<script setup lang="ts">
// Toasts sit just above whichever bottom bar is showing (the tab bar, or the
// quote editor's Send / Present bar); both publish their height.
const toaster = {
  position: 'bottom-center' as const,
  ui: { viewport: 'bottom-[calc(var(--tabbar-h,0px)+var(--actionbar-h,0px)+16px)]' },
}
</script>
