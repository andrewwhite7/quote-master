<script setup lang="ts">
import { billingAccessConfirmed, billingAccessDecision, billingGateTarget } from '~/utils/billingAccess'
import { isNativeApp } from '~/utils/nativeApp'

const emit = defineEmits<{ switched: [orgId: string] }>()

const { session, switchOrg } = useSession()
const billing = useCompanyBilling()
const route = useRoute()
const router = useRouter()
const switching = ref(false)
const multiCompany = computed(() => session.memberships.length > 1)
const roleName = { owner: 'Owner', admin: 'Admin', tech: 'Tech' } as const

async function onSwitchOrg(orgId: string) {
  if (!multiCompany.value || switching.value || orgId === session.member?.orgId) return
  switching.value = true
  try {
    await switchOrg(orgId)
    const read = await billing.read(orgId, true)
    const cached = billing.cached(orgId)
    const ok = billingAccessDecision(read, cached)
    const confirmed = billingAccessConfirmed(read, cached)
    const target = billingGateTarget(route.path, ok, isNativeApp(), confirmed)
    if (target) await router.replace(target)
    emit('switched', orgId)
  } finally {
    switching.value = false
  }
}
</script>

<template>
  <div v-if="multiCompany" class="grid gap-2" data-testid="company-switcher">
    <strong class="block">Company</strong>
    <p class="text-sm text-muted">This account belongs to more than one company. Pick which one to open.</p>
    <div class="grid gap-2" role="group" aria-label="Company">
      <button
        v-for="company in session.memberships"
        :key="company.orgId"
        type="button"
        class="flex min-h-11 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left"
        :class="company.orgId === session.member?.orgId ? 'border-primary bg-primary/10' : 'border-default'"
        :aria-pressed="company.orgId === session.member?.orgId"
        :disabled="switching"
        :data-testid="`company-switch-${company.orgId}`"
        @click="onSwitchOrg(company.orgId)"
      >
        <span class="min-w-0 flex-1">
          <strong class="block break-words">{{ company.orgName || 'Company' }}</strong>
          <span class="text-sm text-muted">{{ roleName[company.role] }}</span>
        </span>
        <UIcon v-if="company.orgId === session.member?.orgId" name="i-lucide-check" class="size-5 shrink-0 text-primary" />
      </button>
    </div>
  </div>
</template>
