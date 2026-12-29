<script setup lang="ts">
// The warranty register: the "a past customer is on the phone" screen.
// Search by name, address or phone; every record answers what was
// installed, what's still covered, and until when.
import type { WarrantyRecord } from '~/utils/types'
import { hasOpenClaim, recordStatus, searchWarranties, sortForRegister } from '~/utils/warranty'
import { dayLabel } from '~/utils/jobs'
import { warrantyCustomer } from '~/utils/jobCustomer'

const { state } = useStore()
const { can } = useSession()
const router = useRouter()
const search = ref('')

const FILTERS = ['All', 'Covered', 'Expiring', 'Expired', 'Lifetime', 'Claims', 'Voided'] as const
type Filter = (typeof FILTERS)[number]
const filter = ref<Filter>('All')

const matches = (r: WarrantyRecord, f: Filter): boolean => {
  const st = recordStatus(r)
  switch (f) {
    case 'All': return true
    case 'Covered': return st === 'covered' || st === 'expiring'
    case 'Expiring': return st === 'expiring'
    case 'Expired': return st === 'expired'
    case 'Lifetime': return !r.voidedAt && r.components.some((c) => !c.supersededAt && c.coverage === 'covered' && c.lifetime)
    case 'Claims': return r.claims.length > 0
    case 'Voided': return !!r.voidedAt
  }
}
const counts = computed(() => Object.fromEntries(FILTERS.map((f) => [f, state.warranties.filter((r) => matches(r, f)).length])) as Record<Filter, number>)
const list = computed(() => {
  const searchable = state.warranties.map((r) => ({ ...r, customer: warrantyCustomer(r, state.jobs.find((j) => j.id === r.jobId)) }))
  return sortForRegister(searchWarranties(searchable, search.value)).filter((r) => matches(r, filter.value))
})
</script>

<template>
  <div>
    <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
      <div class="row">
        <h1 class="large-title" style="flex:1">Warranties</h1>
        <UButton v-if="can.manage" size="xl" icon="i-lucide-plus" style="flex:0 0 auto" @click="router.push('/warranties/new')">Record</UButton>
      </div>
      <UInput v-model="search" type="search" size="xl" icon="i-lucide-search" placeholder="Search name, phone, address" class="w-full" />
      <div class="filters">
        <div class="pills" role="group" aria-label="Show">
          <button v-for="f in FILTERS" :key="f" class="f-pill" :class="{ on: filter === f }" :aria-pressed="filter === f" @click="filter = f">
            <span class="f-label">{{ f }}</span><span class="f-n tabular">{{ counts[f] ?? 0 }}</span>
          </button>
          <span class="pills-end" aria-hidden="true"></span>
        </div>
      </div>

      <EmptyState v-if="!state.warranties.length" icon="i-lucide-shield-check" title="No warranty records yet">
        Records are created on their own when a job is completed. Past work can be added by hand.
        <template v-if="can.manage" #action><UButton size="xl" icon="i-lucide-plus" @click="router.push('/warranties/new')">Add a record</UButton></template>
      </EmptyState>
      <div v-else-if="!list.length" class="no-match">
        <UIcon name="i-lucide-search-x" class="size-6" />
        No warranty records match — check the phone number, or add a record manually.
      </div>
      <div v-else class="wstack">
        <NuxtLink v-for="r in list" :key="r.id" :to="`/warranties/${r.id}`" class="list-row card wrow">
          <span class="grow">
            <strong class="ellipsis" style="display:block">{{ warrantyCustomer(r, state.jobs.find((j) => j.id === r.jobId)).name || 'No name' }}</strong>
            <div class="sub">{{ [r.serviceAddress, `Installed ${dayLabel(r.startDate)}`].filter(Boolean).join(' · ') }}</div>
            <WarrantyChips :record="r" style="margin-top:6px" />
          </span>
          <span v-if="hasOpenClaim(r)" class="claim-flag">Claim open</span>
          <span v-else-if="r.claims.length" class="muted" style="font-size:13px;white-space:nowrap">{{ r.claims.length }} claim{{ r.claims.length > 1 ? 's' : '' }}</span>
          <UIcon name="i-lucide-chevron-right" class="chev size-5" />
        </NuxtLink>
      </div>
    </div>
  </div>
</template>

<style scoped>
.no-match { display: grid; justify-items: center; gap: 8px; color: var(--ink-3); padding: 30px; text-align: center; }
.chev { flex: 0 0 auto; color: var(--ink-3); }
.wstack { display: flex; flex-direction: column; gap: 12px; }
.wrow { align-items: flex-start; min-height: 56px; border-bottom: 1px solid var(--line); border-radius: var(--qm-radius-lg); }
.wrow:active { background: var(--bg); }
.wrow .sub { white-space: normal; }
.claim-flag { flex: 0 0 auto; font-size: 12px; font-weight: 700; color: var(--gold-ink); background: var(--gold-soft); border-radius: var(--radius-full); padding: 2px 8px; white-space: nowrap; }
.section-title { text-transform: none; letter-spacing: 0; font-size: 22px; font-weight: 600; color: var(--ink); }
.filters { position: relative; margin: 12px 0 14px; }
.filters .pills { padding-right: 8px; }
.pills-end { flex: 0 0 28px; }
.filters::after {
  content: "";
  position: absolute; top: 0; right: 0; bottom: 0; width: 36px;
  background: linear-gradient(90deg, transparent, var(--bg));
  pointer-events: none;
}
.pills button.f-pill { display: inline-flex; align-items: center; gap: 8px; }
.f-n {
  display: inline-grid; place-items: center; min-width: 22px; height: 22px; padding: 0 6px;
  border-radius: var(--radius-full); background: var(--navy-soft); color: var(--navy);
  font-size: var(--qm-text-xs); font-weight: 700;
}
.f-pill.on .f-n { background: color-mix(in srgb, var(--color-on-primary) 24%, transparent); color: var(--color-on-primary); }
@media (min-width: 768px) {
  .filters .pills { flex-wrap: wrap; overflow: visible; }
  .filters::after, .pills-end { display: none; }
}
</style>
