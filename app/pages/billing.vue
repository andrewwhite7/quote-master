<script setup lang="ts">
import { purchaseUiAllowed } from '~/utils/nativeApp'

// Native (Capacitor): sign-in only — show a neutral message with no CTA.
// Web: until PR #239 lands, send people home. #239 replaces the web branch
// with Subscribe / Manage billing, and must keep the native branch gated
// (or keep relying on purchaseUiAllowed() + native-purchase middleware).
definePageMeta({ layout: false, colorMode: 'light' })

const router = useRouter()
const allowed = purchaseUiAllowed()

onMounted(() => {
  if (allowed) void router.replace('/')
})
</script>

<template>
  <div v-if="!allowed" class="wrap" data-testid="subscription-on-web">
    <div class="box">
      <img src="/icon.svg" alt="" width="64" height="64" class="logo">
      <h1>Manage your subscription on the web</h1>
      <p class="lead">
        This app is for signing in and doing field work. Subscriptions are managed in a browser, not here.
      </p>
      <!-- No link, no button, no URL — Apple 3.1.3(b) sign-in only. -->
    </div>
  </div>
</template>

<style scoped>
.wrap {
  min-height: 100vh; min-height: 100dvh; display: grid; place-items: center;
  padding: calc(var(--safe-top) + 24px) 20px calc(var(--safe-bottom) + 24px);
  background: linear-gradient(165deg, var(--navy) 0%, var(--navy-ink) 100%);
}
.box {
  width: 100%; max-width: 420px; background: var(--color-surface);
  border-radius: 24px; padding: 32px 24px 24px; box-shadow: var(--qm-shadow-lg);
  display: grid; gap: 12px;
}
.logo { display: block; margin: 0 auto; border-radius: var(--qm-radius-lg); }
h1 { text-align: center; font-size: var(--qm-text-3xl); font-weight: 800; margin: 0; }
.lead { text-align: center; margin: 0; line-height: 1.45; color: var(--ink-2); }
</style>
