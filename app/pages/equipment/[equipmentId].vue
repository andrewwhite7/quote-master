<script setup lang="ts">
// One door or opener at a customer's address. Install and warranty details
// live here so the warranty register (phase 5) can use them.
import type { Equipment, EquipmentKind, Quote } from '~/utils/types'
import { money, optionTotal, quoteDate, uid } from '~/utils/helpers'
import { dayLabel, invoiceLabel, jobTotal } from '~/utils/jobs'
import { INVOICE_STATUS, jobStatus, QUOTE_STATUS } from '~/utils/status'
import { balanceOf } from '~/utils/payments'

definePageMeta({ layout: 'default', compactTabs: false })
const route = useRoute()
const router = useRouter()
const { state, saveEquipment, deleteEquipment } = useStore()
const { can } = useSession()
const { copy, garage } = useTrade()
const toast = useAppToast()
const isNew = route.params.equipmentId === 'new'
const existing = computed(() => isNew ? undefined : state.equipment.find((e) => e.id === route.params.equipmentId))
const customerId = computed(() => String(route.query.customer || existing.value?.customerId || ''))
const customer = computed(() => state.customers.find((c) => c.id === customerId.value))

const now = new Date().toISOString()
const e = reactive<Equipment>(existing.value
  ? structuredClone(toRaw(existing.value))
  : {
      id: uid(), customerId: customerId.value, kind: 'door', brand: '', model: '', size: '',
      springSpecs: {}, installDate: '', warranty: { tier: '' }, notes: '', createdAt: now, updatedAt: now,
    })
e.springSpecs ??= {}
e.warranty ??= { tier: '' }
const kinds: Array<{ id: EquipmentKind, label: string }> = [{ id: 'door', label: 'Door' }, { id: 'opener', label: 'Opener' }]
const winds: Array<{ id: '' | 'left' | 'right', label: string }> = [{ id: '', label: 'Unknown' }, { id: 'left', label: 'Left' }, { id: 'right', label: 'Right' }]
const quotes = computed(() => isNew ? [] : state.quotes
  .filter((q) => q.equipmentId === e.id)
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
/** Register records covering this equipment (the register is the source of truth for coverage). */
const coverageRecords = computed(() => isNew ? [] : state.warranties
  .filter((r) => r.equipmentId === e.id || r.components.some((c) => c.equipmentId === e.id))
  .sort((a, b) => b.startDate.localeCompare(a.startDate)))
const jobs = computed(() => isNew ? [] : state.jobs
  .filter((j) => j.equipmentId === e.id)
  .sort((a, b) => (b.scheduledDate || b.createdAt).localeCompare(a.scheduledDate || a.createdAt)))
const invoices = computed(() => isNew ? [] : state.invoices
  .filter((i) => i.equipmentId === e.id)
  .sort((a, b) => b.number - a.number))
const quoteRange = (q: Quote) => {
  if (q.approval) return money(q.approval.total)
  const totals = q.options.map(optionTotal)
  if (!totals.length) return '-'
  const low = Math.min(...totals), high = Math.max(...totals)
  return low === high ? money(low) : `${money(low)}–${money(high)}`
}

function save() {
  if (!customer.value) return
  e.customerId = customerId.value
  saveEquipment(structuredClone(toRaw(e)))
  toast.show(isNew ? 'Equipment added' : 'Saved')
  router.replace(`/customers/${e.customerId}`)
}
const confirmingDelete = ref(false)
function remove() {
  confirmingDelete.value = true
}
function confirmRemove() {
  confirmingDelete.value = false
  const undo = deleteEquipment(e.id)
  router.replace(`/customers/${e.customerId}`)
  toast.show('Equipment removed', { label: 'Undo', run: undo })
}
</script>

<template>
  <div v-if="customer">
    <header class="topbar">
      <div class="side"><UButton variant="ghost" color="neutral" size="lg" icon="i-lucide-chevron-left" class="back-btn" @click="router.back()">{{ customer.name || 'Customer' }}</UButton></div>
      <h1>{{ isNew ? 'Add equipment' : (e.kind === 'door' ? 'Door' : 'Opener') }}</h1>
      <div class="side end" />
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px + var(--syncchip-h, 0px))">
      <div class="section-title">What’s installed</div>
      <div class="card pad grid2">
        <div class="field"><span>Type</span>
          <div class="chips" role="radiogroup" aria-label="Type">
            <UButton v-for="k in kinds" :key="k.id" size="xl" class="min-h-11" role="radio" :aria-checked="e.kind === k.id" :variant="e.kind === k.id ? 'solid' : 'outline'" :color="e.kind === k.id ? 'primary' : 'neutral'" @click="e.kind = k.id">{{ k.label }}</UButton>
          </div>
        </div>
        <label class="field"><span>Brand</span><UInput v-model="e.brand" size="xl" class="w-full" placeholder="e.g. Clopay, LiftMaster" /></label>
        <label class="field"><span>Model</span><UInput v-model="e.model" size="xl" class="w-full" placeholder="Model or series" /></label>
        <label v-if="e.kind === 'door'" class="field"><span>Door size</span><UInput v-model="e.size" size="xl" class="w-full" placeholder="e.g. 16x7" /></label>
        <div class="field"><label :for="`install-${e.id}`">Installed</label><DateField :id="`install-${e.id}`" v-model="e.installDate" /></div>
      </div>

      <template v-if="e.kind === 'door' && garage">
        <div class="section-title">Springs</div>
        <div class="card pad grid2">
          <label class="field"><span>Wire size</span><UInput v-model="e.springSpecs!.wireSize" size="xl" class="w-full" placeholder="e.g. .225" /></label>
          <label class="field"><span>Length</span><UInput v-model="e.springSpecs!.length" size="xl" class="w-full" placeholder="e.g. 30in" /></label>
          <label class="field"><span>Inside diameter</span><UInput v-model="e.springSpecs!.insideDiameter" size="xl" class="w-full" placeholder="e.g. 2in" /></label>
          <div class="field"><span>Wind</span>
            <div class="chips" role="radiogroup" aria-label="Wind">
              <UButton v-for="w in winds" :key="w.id" size="xl" class="min-h-11" role="radio" :aria-checked="(e.springSpecs!.wind ?? '') === w.id" :variant="(e.springSpecs!.wind ?? '') === w.id ? 'solid' : 'outline'" :color="(e.springSpecs!.wind ?? '') === w.id ? 'primary' : 'neutral'" @click="e.springSpecs!.wind = w.id">{{ w.label }}</UButton>
            </div>
          </div>
          <label class="field"><span>Cycle life</span><UInput v-model="e.springSpecs!.cycleLife" size="xl" class="w-full" placeholder="e.g. 10,000 / 25,000 / lifetime" /></label>
        </div>
      </template>

      <div class="section-title">Notes on this equipment</div>
      <p class="muted equip-note">Notes for the next visit. The coverage the office stands behind is the register, below.</p>
      <div class="card pad grid2">
        <label class="field"><span>Tier / coverage</span><UInput v-model="e.warranty!.tier" size="xl" class="w-full" :placeholder="garage ? 'e.g. Lifetime spring, 5-year parts' : 'e.g. 1-year parts and labor'" /></label>
        <label class="field"><span>Parts (months)</span><UInput v-model.number="e.warranty!.partsMonths" size="xl" class="w-full" type="number" inputmode="numeric" min="0" placeholder="e.g. 60" /></label>
        <label class="field"><span>Labor (months)</span><UInput v-model.number="e.warranty!.laborMonths" size="xl" class="w-full" type="number" inputmode="numeric" min="0" placeholder="e.g. 12" /></label>
        <div class="field"><label :for="`warranty-${e.id}`">Expires</label><DateField :id="`warranty-${e.id}`" v-model="e.warranty!.expiresAt" /></div>
        <label class="field" style="grid-column:1/-1"><span>Warranty notes</span><UTextarea v-model="e.warranty!.notes" class="w-full" :rows="2" placeholder="What’s covered, exclusions, claim process…" /></label>
      </div>

      <template v-if="!isNew">
        <div class="section-title">Coverage from the register <span class="count">{{ coverageRecords.length }}</span></div>
        <p class="muted equip-note">This is the warranty record for this equipment. It comes from completed jobs, not the notes above.</p>
        <div class="list">
          <NuxtLink v-for="r in coverageRecords" :key="r.id" :to="`/warranties/${r.id}`" class="list-row">
            <span class="grow">
              <strong>{{ r.customer.name || 'Customer' }}</strong>
              <div class="sub">Installed {{ r.startDate }}</div>
              <WarrantyChips :record="r" style="margin-top:6px" />
            </span>
            <UIcon name="i-lucide-chevron-right" class="chev" />
          </NuxtLink>
          <div v-if="!coverageRecords.length" class="list-row muted">No register coverage for this equipment yet</div>
        </div>
      </template>

      <div class="section-title">Notes</div>
      <div class="card pad"><label class="field"><span>Anything the next tech should know</span><UTextarea v-model="e.notes" class="w-full" :rows="3" :placeholder="copy.equipmentNotesPlaceholder" /></label></div>

      <UButton block size="xl" class="min-h-[54px] mt-[22px]" @click="save">{{ isNew ? 'Add equipment' : 'Save' }}</UButton>
      <UButton v-if="!isNew" block size="xl" color="error" variant="outline" icon="i-lucide-trash-2" class="min-h-12 mt-2.5" @click="remove">Remove equipment</UButton>

      <template v-if="!isNew">
        <div class="section-title">Photos of this equipment</div>
        <PhotoGrid :equipment-id="e.id" />

        <div class="section-title">Quotes <span class="count">{{ quotes.length }}</span></div>
        <div class="list">
          <NuxtLink v-for="q in quotes" :key="q.id" :to="`/q/${q.id}`" class="list-row">
            <span class="grow"><strong>Quote #{{ q.number }} · {{ q.title }}</strong><span class="sub history-sub">{{ quoteDate(q) }}</span></span>
            <span class="history-right">
              <strong v-if="can.revenue" class="tabular">{{ quoteRange(q) }}</strong>
              <StatusBadge :status="QUOTE_STATUS[q.status]" />
            </span>
          </NuxtLink>
          <div v-if="!quotes.length" class="list-row muted">No quotes for this equipment yet</div>
        </div>

        <div class="section-title">Jobs <span class="count">{{ jobs.length }}</span></div>
        <div class="list">
          <NuxtLink v-for="j in jobs" :key="j.id" :to="`/jobs/${j.id}`" class="list-row">
            <span class="grow"><strong>{{ dayLabel(j.scheduledDate) }}</strong><span class="sub history-sub">{{ j.description || j.serviceAddress }}</span></span>
            <span class="history-right">
              <strong v-if="can.revenue" class="tabular">{{ money(jobTotal(j)) }}</strong>
              <StatusBadge :status="jobStatus(j)" />
            </span>
          </NuxtLink>
          <div v-if="!jobs.length" class="list-row muted">No jobs for this equipment yet</div>
        </div>

        <template v-if="can.revenue">
          <div class="section-title">Invoices <span class="count">{{ invoices.length }}</span></div>
          <div class="list">
            <NuxtLink v-for="invoice in invoices" :key="invoice.id" :to="`/invoices/${invoice.id}`" class="list-row">
              <span class="grow"><strong>{{ invoiceLabel(invoice.number) }}</strong><span class="sub history-sub">{{ quoteDate(invoice) }}</span></span>
              <span class="history-right">
                <strong class="tabular">{{ invoice.status === 'paid' ? money(invoice.total) : `${money(balanceOf(invoice))} due` }}</strong>
                <StatusBadge :status="INVOICE_STATUS[invoice.status === 'paid' ? 'paid' : invoice.status === 'partial' ? 'partial' : 'unpaid']" />
              </span>
            </NuxtLink>
            <div v-if="!invoices.length" class="list-row muted">No invoices for this equipment yet</div>
          </div>
        </template>
      </template>
    </div>
    <div v-if="confirmingDelete" class="sheet-backdrop" @click.self="confirmingDelete = false">
      <div class="sheet" role="alertdialog" aria-labelledby="delete-equipment-h">
        <div class="grab" />
        <h2 id="delete-equipment-h">Remove this {{ e.kind }}?</h2>
        <p>Its record will be removed. Existing quotes, jobs, and invoices keep their copied history but lose this equipment link.</p>
        <UButton color="error" block size="xl" class="min-h-[54px]" @click="confirmRemove">Remove equipment</UButton>
        <UButton variant="soft" color="neutral" block size="xl" class="mt-2" @click="confirmingDelete = false">Keep equipment</UButton>
      </div>
    </div>
  </div>
  <div v-else class="page empty"><h2>Customer not found</h2><UButton to="/customers" size="xl" variant="soft" color="neutral" class="mt-3">Back to customers</UButton></div>
</template>

<style scoped>
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.equip-note { margin: 0 4px 8px; font-size: var(--qm-text-sm); }
.section-title { text-transform: none; letter-spacing: 0; font-size: 22px; font-weight: 600; color: var(--ink); }
.history-right { display: grid; justify-items: end; gap: var(--space-1); flex: 0 0 auto; font-size: var(--text-md); }
.history-sub { display: block; }
.back-btn { padding-left: 4px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
</style>
