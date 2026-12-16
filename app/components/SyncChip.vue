<script setup lang="ts">
// A small sync status chip (#134, #170, #174). The full sync row lives in
// Settings. The chip shows at once while offline with changes waiting, or
// while there is a sync problem. An ordinary online upload stays hidden
// unless it is still waiting after several seconds.
//
// The chip is fixed, over the page, just above the tab bar and whichever
// bottom bar is showing (quote Send / Present, or the job / invoice money
// bar). It is not in the page flow, so appearing never pushes content.
import { currentSync, storeGen } from '~/composables/useStore'
import { failedPhotoCount } from '~/composables/usePhotos'
import { createSyncChipClock, type SyncChipState } from '~/utils/syncChip'
import type { SyncStatus } from '~/utils/sync'

const route = useRoute()
const router = useRouter()

// Never on customer-facing screens (shared quote / pay links, present mode,
// the public pages) or where the status already lives (Settings, sign-in).
const hidden = computed(() => {
  const p = route.path
  return p.startsWith('/s/') || p.startsWith('/pay/') || p.startsWith('/c/') || p.endsWith('/present')
    || p === '/view' || p === '/login' || p === '/sms-privacy' || p === '/privacy' || p === '/confirm'
    || p === '/settings'
})

const chip = ref<SyncChipState | null>(null)
// 0 while the chip is hidden, so list padding and the toaster stay put.
const row = ref<HTMLElement | null>(null)
useBarHeight(row, '--syncchip-h')

function readStatus(): SyncStatus | null {
  // Re-read the engine whenever the store (re)builds; before sign-in there
  // is none, and the chip stays hidden.
  void storeGen.value
  if (hidden.value) return null
  const s = currentSync()
  if (!s) return null
  const st = s.status
  return { state: st.state, lastSynced: st.lastSynced, pending: st.pending, error: st.error, retrying: st.retrying, refused: st.refused, photosFailed: failedPhotoCount() }
}

const clock = createSyncChipClock({
  onFire: () => { chip.value = clock.show(readStatus()) },
})

watch(readStatus, () => { chip.value = clock.show(readStatus()) }, { immediate: true })
onUnmounted(() => clock.stop())

function tap() {
  const s = currentSync()
  if (!s) return
  // A sync problem can be retried right here; offline and a slow upload go
  // to the Settings sync row, which spells out what will upload. A refused
  // chip also goes to Settings, not run(): retrying would be refused again.
  if (s.status.state === 'error') void s.run()
  else void router.push('/settings')
}
</script>

<template>
  <div v-if="chip" ref="row" class="sync-chip-row no-print" :class="{ 'quick-bill': route.name === 'invoices-quick-bill' }">
    <button type="button" class="sync-chip" :class="chip.kind" @click="tap">
      <UIcon :name="chip.icon" class="size-4 shrink-0" aria-hidden="true" />
      <span>{{ chip.label }}</span>
    </button>
  </div>
</template>

<style scoped>
/* Fixed, so the row is not in document flow and cannot shift the page.
   Bottom clears the tab bar, the money / action bar, and the home indicator.
   The row itself ignores taps; only the pill takes them. */
.sync-chip-row {
  position: fixed;
  z-index: 30;
  left: 0; right: 0;
  bottom: calc(max(var(--tabbar-h, 0px) + var(--actionbar-h, 0px), var(--safe-bottom)) + 12px);
  display: flex; justify-content: center; align-items: flex-end;
  /* Room above the pill, counted in --syncchip-h, so a toast clears it. */
  padding-top: 8px;
  padding-left: max(12px, env(safe-area-inset-left));
  padding-right: max(12px, env(safe-area-inset-right));
  pointer-events: none;
  box-sizing: border-box;
}
/* Keep the chip above the Quick bill form so it cannot cover a field. */
.sync-chip-row.quick-bill {
  position: static;
  padding-top: calc(var(--safe-top) + 8px);
}
.sync-chip {
  display: inline-flex; align-items: center; gap: 7px;
  min-height: 44px; min-width: 44px; padding: 6px 14px;
  border-radius: var(--radius-full);
  font-size: var(--qm-text-sm, 13px); font-weight: 700; line-height: 1.25;
  cursor: pointer;
  pointer-events: auto;
  box-shadow: var(--qm-shadow);
}
.sync-chip.pending {
  background: var(--color-surface);
  color: var(--color-on-surface-variant);
  border: 1px solid var(--color-outline-variant);
}
.sync-chip.offline {
  background: var(--color-warning-container);
  color: var(--color-warning);
  border: 1px solid var(--color-warning-outline);
}
.sync-chip.error,
.sync-chip.refused {
  background: var(--red-soft);
  color: var(--red);
  border: 1px solid var(--color-error);
}
</style>
