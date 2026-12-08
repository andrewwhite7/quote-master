<script setup lang="ts">
// A small sync status chip at the top of the app (#134, #170). The full sync
// row lives in Settings, which a tech in a basement with no signal would never
// open. The chip stays up while offline, while a change is still unsynced, or
// while there is a sync problem, and hides only when online and fully synced.
//
// Like UpdateBanner it sits in the page flow in app.vue, so it never covers
// the page title or content, and pages stack below it.
import { currentSync, storeGen } from '~/composables/useStore'
import { syncChipFor } from '~/utils/syncChip'

const route = useRoute()
const router = useRouter()

// Never on customer-facing screens (shared quote / pay links, present mode,
// the public pages) or where the status already lives (Settings, sign-in).
const hidden = computed(() => {
  const p = route.path
  return p.startsWith('/s/') || p.startsWith('/pay/') || p.endsWith('/present')
    || p === '/view' || p === '/login' || p === '/sms-privacy' || p === '/confirm'
    || p === '/settings'
})

const chip = computed(() => {
  // Re-read the engine whenever the store (re)builds; before sign-in there
  // is none, and the chip stays hidden.
  void storeGen.value
  if (hidden.value) return null
  const s = currentSync()
  return s ? syncChipFor(s.status) : null
})

function tap() {
  const s = currentSync()
  if (!s) return
  // A sync problem can be retried right here; offline goes to the Settings
  // sync row, which spells out what will upload when signal returns.
  if (s.status.state === 'error') void s.run()
  else void router.push('/settings')
}
</script>

<template>
  <div v-if="chip" class="sync-chip-row no-print">
    <button type="button" class="sync-chip" :class="chip.kind" @click="tap">
      <UIcon :name="chip.icon" class="size-4 shrink-0" aria-hidden="true" />
      <span>{{ chip.label }}</span>
    </button>
  </div>
</template>

<style scoped>
.sync-chip-row {
  display: flex; justify-content: center;
  padding: 8px 12px 0;
  background: var(--bg);
  box-sizing: border-box; width: 100%;
}
.sync-chip {
  display: inline-flex; align-items: center; gap: 7px;
  min-height: 36px; padding: 6px 14px;
  border-radius: var(--radius-full);
  font-size: var(--qm-text-sm, 13px); font-weight: 700; line-height: 1.25;
  cursor: pointer;
}
.sync-chip.offline {
  background: var(--color-warning-container);
  color: var(--color-warning);
  border: 1px solid var(--color-warning-outline);
}
.sync-chip.error {
  background: var(--red-soft);
  color: var(--red);
  border: 1px solid var(--color-error);
}
</style>
