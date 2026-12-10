<script setup lang="ts">
import { App as CapApp } from '@capacitor/app'
import type { PluginListenerHandle } from '@capacitor/core'
import { closeStore, useStore } from '~/composables/useStore'
import { fetchCompanyPlan } from '~/utils/fetchCompanyPlan'
import { planScreenAfterCheck } from '~/utils/nativePlanStatus'
import { isNativeApp, purchaseUiAllowed } from '~/utils/nativeApp'

// Native: status only when the company's plan is inactive. No link, no URL,
// no price (Apple 3.1.3(c) — enterprise / B2B services, purchased by the
// organization outside the app). Web: until PR #239 lands, send people home.
// #239 replaces the web branch and must keep this native branch free of
// purchase buttons and checkout links.
definePageMeta({ layout: false, colorMode: 'light' })

const router = useRouter()
const supabase = useSupabaseClient()
const { session, load, signOut } = useSession()

const showing = ref(false)
const checking = ref(!purchaseUiAllowed())
const note = ref('')
let generation = 0
let resumeHandle: PluginListenerHandle | undefined

if (purchaseUiAllowed()) {
  await navigateTo('/', { replace: true })
}

async function recheck() {
  if (purchaseUiAllowed()) {
    await router.replace('/')
    return
  }
  const gen = ++generation
  checking.value = true
  note.value = ''
  const member = session.member ?? await load()
  if (gen !== generation) return
  if (!member) {
    checking.value = false
    await router.replace('/login')
    return
  }
  const check = await fetchCompanyPlan(supabase, member.orgId)
  if (gen !== generation) return
  checking.value = false
  const next = planScreenAfterCheck(check, showing.value)
  if (next === 'home') {
    await router.replace('/')
    return
  }
  const wasShowing = showing.value
  showing.value = true
  if (check.state === 'unknown') {
    note.value = navigator.onLine
      ? 'Couldn’t check the plan. Try again in a moment.'
      : 'Offline. Try again with signal.'
  } else if (wasShowing) {
    note.value = 'The plan is still inactive.'
  }
}

async function doSignOut() {
  try {
    const { sync } = useStore()
    await sync.run()
    if (sync.status.pending && !confirm(`${sync.status.pending} change(s) haven't uploaded yet and will be lost if you sign out. Sign out anyway?`)) return
    closeStore(true)
  } catch {
    // Store never started. Still sign out.
  }
  await signOut()
  await router.replace('/login')
}

onMounted(() => {
  void recheck()
  if (!isNativeApp()) return
  void CapApp.addListener('resume', () => { void recheck() }).then((handle) => {
    resumeHandle = handle
  })
})

onUnmounted(() => {
  generation += 1
  void resumeHandle?.remove()
})
</script>

<template>
  <div v-if="!purchaseUiAllowed()" class="wrap" data-testid="subscription-on-web">
    <div class="box" :aria-busy="checking">
      <img src="/icon.svg" alt="" width="64" height="64" class="logo">
      <template v-if="showing">
        <h1>Your company’s SquatchFlow plan is inactive</h1>
        <p class="lead">An account owner can manage it from the SquatchFlow website.</p>
      </template>
      <template v-else>
        <h1>Checking the plan</h1>
        <p class="lead">Looking up this company’s SquatchFlow plan.</p>
      </template>
      <p v-if="note" class="note" role="status">{{ note }}</p>
      <!-- No link, no URL, no price — Apple 3.1.3(c). -->
      <div class="actions">
        <button class="btn primary block" type="button" :disabled="checking" @click="recheck">
          {{ checking ? 'Checking…' : 'Check again' }}
        </button>
        <button class="btn block" type="button" @click="doSignOut">Sign out</button>
      </div>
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
.note {
  margin: 0; padding: 12px 14px; border-radius: var(--qm-radius-md);
  background: var(--ui-bg-muted); color: var(--ink-2); font-weight: 600;
  line-height: 1.4; text-align: center;
}
.actions { display: grid; gap: 12px; margin-top: 8px; }
</style>
