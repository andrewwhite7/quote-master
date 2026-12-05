<script setup lang="ts">
// One door or opener at a customer's address. Install and warranty details
// live here so the warranty register (phase 5) can use them.
import type { Equipment, EquipmentKind, Quote } from '~/utils/types'
import { money, optionTotal, quoteDate, uid } from '~/utils/helpers'
import { dayLabel, invoiceLabel, JOB_STATUS_LABEL, jobTotal } from '~/utils/jobs'
import { balanceOf } from '~/utils/payments'

definePageMeta({ layout: false })
const route = useRoute()
const router = useRouter()
const { state, saveEquipment, deleteEquipment } = useStore()
const { can } = useSession()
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
      <div class="side"><button class="btn ghost sm" style="padding-left:4px" @click="router.back()">‹ {{ customer.name || 'Customer' }}</button></div>
      <h1>{{ isNew ? 'Add equipment' : (e.kind === 'door' ? 'Door' : 'Opener') }}</h1>
      <div class="side end" />
    </header>
    <div class="page" style="padding-bottom:calc(var(--safe-bottom) + 40px)">
      <div class="section-title">What’s installed</div>
      <div class="card pad grid2">
        <label class="field"><span>Type</span>
          <select v-model="e.kind" class="input">
            <option v-for="k in kinds" :key="k.id" :value="k.id">{{ k.label }}</option>
          </select>
        </label>
        <label class="field"><span>Brand</span><input v-model="e.brand" class="input" placeholder="e.g. Clopay, LiftMaster"></label>
        <label class="field"><span>Model</span><input v-model="e.model" class="input" placeholder="Model or series"></label>
        <label v-if="e.kind === 'door'" class="field"><span>Door size</span><input v-model="e.size" class="input" placeholder="e.g. 16x7"></label>
        <label class="field"><span>Installed</span><DateField :id="`install-${e.id}`" v-model="e.installDate" /></label>
      </div>

      <template v-if="e.kind === 'door'">
        <div class="section-title">Springs</div>
        <div class="card pad grid2">
          <label class="field"><span>Wire size</span><input v-model="e.springSpecs!.wireSize" class="input" placeholder="e.g. .225"></label>
          <label class="field"><span>Length</span><input v-model="e.springSpecs!.length" class="input" placeholder="e.g. 30in"></label>
          <label class="field"><span>Inside diameter</span><input v-model="e.springSpecs!.insideDiameter" class="input" placeholder="e.g. 2in"></label>
          <label class="field"><span>Wind</span>
            <select v-model="e.springSpecs!.wind" class="input">
              <option value="">Unknown</option>
              <option value="left">Left</option>
              <option value="right">Right</option>
            </select>
          </label>
          <label class="field"><span>Cycle life</span><input v-model="e.springSpecs!.cycleLife" class="input" placeholder="e.g. 10,000 / 25,000 / lifetime"></label>
        </div>
      </template>

      <div class="section-title">Notes on this equipment</div>
      <p class="muted equip-note">Notes for the next visit. The coverage the office stands behind is the register, below.</p>
      <div class="card pad grid2">
        <label class="field"><span>Tier / coverage</span><input v-model="e.warranty!.tier" class="input" placeholder="e.g. Lifetime spring, 5-year parts"></label>
        <label class="field"><span>Parts (months)</span><input v-model.number="e.warranty!.partsMonths" class="input" type="number" inputmode="numeric" min="0" placeholder="e.g. 60"></label>
        <label class="field"><span>Labor (months)</span><input v-model.number="e.warranty!.laborMonths" class="input" type="number" inputmode="numeric" min="0" placeholder="e.g. 12"></label>
        <label class="field"><span>Expires</span><DateField :id="`warranty-${e.id}`" v-model="e.warranty!.expiresAt" /></label>
        <label class="field" style="grid-column:1/-1"><span>Warranty notes</span><textarea v-model="e.warranty!.notes" class="input" rows="2" placeholder="What’s covered, exclusions, claim process…" /></label>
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
            <span class="chev">›</span>
          </NuxtLink>
          <div v-if="!coverageRecords.length" class="list-row muted">No register coverage for this equipment yet</div>
        </div>
      </template>

      <div class="section-title">Notes</div>
      <div class="card pad"><label class="field"><span>Anything the next tech should know</span><textarea v-model="e.notes" class="input" rows="3" placeholder="Gate code, door condition, spring history, customer preferences…" /></label></div>

      <button class="btn primary block" style="margin-top:22px;min-height:54px" @click="save">{{ isNew ? 'Add equipment' : 'Save' }}</button>
      <button v-if="!isNew" class="btn danger block" style="margin-top:10px" @click="remove">Remove equipment</button>

      <template v-if="!isNew">
        <div class="section-title">Photos of this equipment</div>
        <PhotoGrid :equipment-id="e.id" />

        <div class="section-title">Quotes <span class="count">{{ quotes.length }}</span></div>
        <div class="list">
          <NuxtLink v-for="q in quotes" :key="q.id" :to="`/q/${q.id}`" class="list-row">
            <span class="grow"><strong>Quote #{{ q.number }} · {{ q.title }}</strong><span class="sub history-sub">{{ quoteDate(q) }}</span></span>
            <span class="history-right">
              <strong v-if="can.revenue" class="tabular">{{ quoteRange(q) }}</strong>
              <span class="chip" :class="q.status">{{ q.status }}</span>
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
              <span class="chip" :class="j.status">{{ JOB_STATUS_LABEL[j.status] }}</span>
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
                <span class="chip" :class="invoice.status">{{ invoice.status === 'paid' ? 'Paid' : invoice.status === 'partial' ? 'Part paid' : 'Unpaid' }}</span>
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
        <button class="btn danger block" style="min-height:54px" @click="confirmRemove">Remove equipment</button>
        <button class="btn block" style="margin-top:8px" @click="confirmingDelete = false">Keep equipment</button>
      </div>
    </div>
  </div>
  <div v-else class="page empty"><h2>Customer not found</h2><NuxtLink to="/customers" class="btn" style="margin-top:12px">Back to customers</NuxtLink></div>
</template>

<style scoped>
.count { background: var(--navy-soft); color: var(--navy); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--qm-text-xs); letter-spacing: 0; }
.equip-note { margin: 0 4px 8px; font-size: var(--qm-text-sm); }
.section-title { text-transform: none; letter-spacing: 0; font-size: var(--qm-text-lg); font-weight: 600; color: var(--ink); }
.history-right { display: grid; justify-items: end; gap: var(--space-1); flex: 0 0 auto; font-size: var(--text-md); }
.history-sub { display: block; }
.chip { text-transform: none; }
</style>
