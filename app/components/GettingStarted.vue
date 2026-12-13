<script setup lang="ts">
// Today "Getting started" checklist (#305). Owner/admin only, onboarded orgs
// only. Milestones complete from real data. "Hide" is per user and company
// (this device's storage), so one person hiding it doesn't hide it for the team.
// Collapsible to one row, and collapsed by default once the company has jobs so
// it doesn't push the schedule down on a phone.
import { checklistHideKey, deriveChecklist } from '~/utils/gettingStarted'
import { fetchConnectState, type ConnectState } from '~/utils/stripeConnect'
import { purchaseUiAllowed } from '~/utils/nativeApp'

const { state } = useStore()
const { can, session } = useSession()
// Native apps never show Stripe Connect or any purchase UI.
const stripeConnect = !!useRuntimeConfig().public.stripeConnect && purchaseUiAllowed()

const hideKey = computed(() => session.member ? checklistHideKey(session.member.userId, session.member.orgId) : '')
const hidden = ref(false)
const open = ref(true)
const stripeState = ref<ConnectState>('not_connected')

onMounted(async () => {
  try { hidden.value = !!hideKey.value && localStorage.getItem(hideKey.value) === '1' } catch { /* private mode */ }
  open.value = !(Array.isArray(state.jobs) && state.jobs.length > 0)
  if (stripeConnect) {
    const { data } = await useSupabaseClient().auth.getSession()
    if (data.session) stripeState.value = await fetchConnectState(data.session.access_token, session.member?.orgId ?? '')
  }
})

const list = computed(() => deriveChecklist({
  settings: state.settings,
  catalog: state.catalog,
  quotes: state.quotes,
  manage: can.manage,
  stripeConnect,
  stripeState: stripeState.value,
}))
const pct = computed(() => Math.round((list.value.done / list.value.total) * 100))
function hide() {
  hidden.value = true
  try { if (hideKey.value) localStorage.setItem(hideKey.value, '1') } catch { /* private mode */ }
}
</script>

<template>
  <section v-if="list.visible && !hidden" class="gs" data-testid="getting-started" aria-labelledby="gs-h">
    <button type="button" class="gs-head" :aria-expanded="open" aria-controls="gs-body" data-testid="gs-toggle" @click="open = !open">
      <h2 id="gs-h">Getting started</h2>
      <span class="muted">·</span>
      <span class="muted" data-testid="gs-count">{{ list.done }} of {{ list.total }}</span>
      <UIcon :name="open ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-5 chev" aria-hidden="true" />
    </button>
    <div v-show="open" id="gs-body">
      <div class="gs-bar" role="progressbar" :aria-valuenow="list.done" aria-valuemin="0" :aria-valuemax="list.total" aria-label="Setup progress"><div :style="{ width: pct + '%' }" /></div>
      <ul>
        <li v-for="i in list.items" :key="i.key" :data-done="i.done" :data-testid="`gs-${i.key}`">
          <NuxtLink :to="i.to" class="gs-row">
            <UIcon :name="i.done ? 'i-lucide-circle-check' : 'i-lucide-circle'" class="size-6" :class="i.done ? 'ok' : 'todo'" aria-hidden="true" />
            <span class="lbl">{{ i.label }}</span>
            <span v-if="i.done" class="done-word">Done</span>
          </NuxtLink>
        </li>
      </ul>
      <button type="button" class="gs-skip" data-testid="gs-dismiss" @click="hide">Hide</button>
    </div>
  </section>
</template>

<style scoped>
.gs { margin: 0 0 18px; padding: 4px 16px 6px; border-radius: var(--qm-radius-lg); background: var(--color-surface); border: 1px solid var(--line); }
.gs-head { display: flex; align-items: center; gap: 8px; width: 100%; min-height: 48px; text-align: left; }
.chev { margin-left: auto; color: var(--ink-3); }
h2 { margin: 0; font-size: var(--qm-text-lg); font-weight: 700; }
.gs-bar { height: 6px; border-radius: 99px; background: var(--navy-soft); margin: 4px 0; overflow: hidden; }
.gs-bar div { height: 100%; background: var(--ui-primary); transition: width .2s; }
@media (prefers-reduced-motion: reduce) { .gs-bar div { transition: none; } }
ul { list-style: none; margin: 0; padding: 0; }
.gs-row { display: flex; align-items: center; gap: 12px; min-height: 48px; font-weight: 600; }
.lbl { flex: 1; min-width: 0; }
.ok { color: var(--green); }
.todo { color: var(--ink-3); }
.done-word { font-size: var(--qm-text-sm); font-weight: 700; color: var(--green); }
.gs-skip { min-height: 44px; min-width: 44px; padding: 0 4px; color: var(--ink-3); font-size: var(--qm-text-sm); font-weight: 600; }
</style>
