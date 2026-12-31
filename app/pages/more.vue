<script setup lang="ts">
// The More tab (phones, iPad portrait): everything that isn't a main tab.
// On iPad landscape and desktop these sit directly in the sidebar.
import { navItems } from '~/utils/nav'
import { closeStore } from '~/composables/useStore'
import { unsavedSignOutCount } from '~/utils/signOutWarning'

const { can, signOut, session } = useSession()
const { sync } = useStore()
const router = useRouter()
const items = computed(() => navItems(can, 'Today', session.member?.trade).filter((i) => i.more))
const signOutOpen = ref(false)
const unsaved = computed(() => unsavedSignOutCount(sync.status))

function doSignOut() {
  // Count now and show the dialog immediately. sync.run() can take several
  // seconds, which hid the warning. Uploads continue while the dialog is up.
  if (unsaved.value > 0) {
    signOutOpen.value = true
    void sync.run()
    return
  }
  void finishSignOut()
}
async function finishSignOut() {
  signOutOpen.value = false
  closeStore(true)
  await signOut()
  router.replace('/login')
}
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="large-title">More</h1>
    <div class="list">
      <NuxtLink v-for="i in items" :key="i.to" :to="i.to" class="list-row">
        <span class="more-ico"><UIcon :name="i.icon" class="size-5" /></span>
        <span class="grow"><strong>{{ i.label }}</strong><div class="sub">{{ i.hint }}</div></span>
        <UIcon name="i-lucide-chevron-right" class="chev size-5" />
      </NuxtLink>
      <NuxtLink v-if="can.manage" to="/settings#customer-emails" class="list-row" data-testid="more-notifications">
        <span class="more-ico"><UIcon name="i-lucide-bell" class="size-5" /></span>
        <span class="grow"><strong>Notification settings</strong><div class="sub">Job booked, reminders, and finished emails</div></span>
        <UIcon name="i-lucide-chevron-right" class="chev size-5" />
      </NuxtLink>
      <button type="button" class="list-row sign-out" data-testid="more-sign-out" @click="doSignOut">
        <span class="more-ico"><UIcon name="i-lucide-log-out" class="size-5" /></span>
        <span class="grow"><strong>Sign out</strong><div class="sub">Leave this company on this device</div></span>
      </button>
    </div>
    <SignOutConfirm :open="signOutOpen" :unsaved="unsaved" @confirm="finishSignOut" @cancel="signOutOpen = false" />
  </div>
</template>

<style scoped>
.more-ico { flex: 0 0 36px; height: 36px; border-radius: var(--qm-radius-md); display: grid; place-items: center; background: var(--bg); color: var(--ui-primary); }
.chev { color: var(--ink-3); }
.sign-out { width: 100%; text-align: left; background: none; border: 0; color: inherit; font: inherit; cursor: pointer; }
</style>
