<script setup lang="ts">
import type { CatalogItem, QuoteOption, QuoteStatus } from '~/utils/types'
import { cloneOption, money, uid } from '~/utils/helpers'
import { encodeQuote } from '~/utils/share'

const route = useRoute()
const router = useRouter()
const { state, duplicateQuote, addOnFromCatalog } = useStore()
const q = computed(() => state.quotes.find((x) => x.id === route.params.id))

// Keep updatedAt current without touching it on every keystroke.
watch(() => q.value && JSON.stringify([q.value.customer, q.value.options, q.value.addOns, q.value.title, q.value.note]), (n, o) => {
  if (q.value && o) q.value.updatedAt = new Date().toISOString()
})

const addingOption = ref(false)
const addingExtra = ref(false)
const toast = ref('')
let toastT: ReturnType<typeof setTimeout>
const say = (m: string) => { toast.value = m; clearTimeout(toastT); toastT = setTimeout(() => (toast.value = ''), 2200) }

function addOption(src?: QuoteOption) {
  addingOption.value = false
  q.value!.options.push(src
    ? cloneOption(src)
    : { id: uid(), tier: `Option ${q.value!.options.length + 1}`, name: '', tagline: '', badge: '', features: [], items: [] })
}
function moveOption(i: number, dir: -1 | 1) {
  const o = q.value!.options
  const [x] = o.splice(i, 1)
  o.splice(i + dir, 0, x!)
}
function addExtra(c: CatalogItem | null) {
  addingExtra.value = false
  q.value!.addOns.push(c ? addOnFromCatalog(c) : { id: uid(), name: '', price: 0, selected: false })
}

async function shareLink() {
  const url = `${location.origin}/view#${await encodeQuote(q.value!, state.settings)}`
  if (q.value!.status === 'draft') q.value!.status = 'sent'
  const first = q.value!.customer.name.trim().split(/\s+/)[0]
  const text = `Hi${first ? ' ' + first : ''}, here's your quote from ${state.settings.businessName}:`
  if (navigator.share) {
    try { await navigator.share({ title: `Quote #${q.value!.number}`, text, url }) } catch { /* cancelled */ }
  } else {
    await navigator.clipboard.writeText(url)
    say('Link copied')
  }
}
async function textCustomer() {
  const url = `${location.origin}/view#${await encodeQuote(q.value!, state.settings)}`
  if (q.value!.status === 'draft') q.value!.status = 'sent'
  const first = q.value!.customer.name.trim().split(/\s+/)[0]
  const body = `Hi${first ? ' ' + first : ''}, here's your quote from ${state.settings.businessName}: ${url}`
  location.href = `sms:${q.value!.customer.phone.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(body)}`
}

function remove() {
  if (!confirm(`Delete quote #${q.value!.number}? This can't be undone.`)) return
  state.quotes.splice(state.quotes.indexOf(q.value!), 1)
  router.replace('/')
}
function dup() {
  const n = duplicateQuote(q.value!.id)
  if (n) router.push(`/q/${n.id}`)
}
const statuses: QuoteStatus[] = ['draft', 'sent', 'approved', 'declined']
const approvedOption = computed(() => q.value?.options.find((o) => o.id === q.value?.approval?.optionId))
</script>

<template>
  <div v-if="q">
    <header class="topbar">
      <NuxtLink to="/" class="btn ghost sm" style="padding-left:0">‹ Quotes</NuxtLink>
      <h1 style="text-align:center">#{{ q.number }}</h1>
      <NuxtLink :to="`/q/${q.id}/present`" class="btn primary sm">Present</NuxtLink>
    </header>

    <div class="page">
      <div class="row" style="flex-wrap:wrap;gap:8px">
        <select v-model="q.status" class="input" style="width:auto;min-height:36px;padding:4px 10px;text-transform:capitalize">
          <option v-for="s in statuses" :key="s" :value="s">{{ s }}</option>
        </select>
        <span class="spacer" />
        <button class="btn sm" :disabled="!q.customer.phone" @click="textCustomer">Text to customer</button>
        <button class="btn sm" @click="shareLink">Share link</button>
      </div>

      <div v-if="q.approval" class="card approved">
        <div>
          <strong>Approved: {{ approvedOption?.name ?? 'option removed' }} · {{ money(q.approval.total) }}</strong>
          <div class="muted" style="font-size:14px">
            {{ q.approval.signedName }} · {{ new Date(q.approval.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }}
          </div>
        </div>
        <img v-if="q.approval.signature" :src="q.approval.signature" alt="Signature">
      </div>

      <div class="section-title">Customer</div>
      <div class="card" style="padding:14px">
        <div class="grid2">
          <label class="field"><span>Name</span><input v-model="q.customer.name" class="input" autocomplete="off" placeholder="Jane Smith"></label>
          <label class="field"><span>Phone</span><input v-model="q.customer.phone" class="input" type="tel" inputmode="tel" placeholder="469-555-0100"></label>
          <label class="field"><span>Email</span><input v-model="q.customer.email" class="input" type="email" inputmode="email" autocapitalize="off"></label>
          <label class="field"><span>Address</span><input v-model="q.customer.address" class="input" placeholder="123 Main St, Garland"></label>
        </div>
      </div>

      <div class="section-title">Quote</div>
      <div class="card" style="padding:14px;display:grid;gap:10px">
        <label class="field"><span>Title</span><input v-model="q.title" class="input"></label>
        <label class="field"><span>Note to customer (optional)</span><textarea v-model="q.note" class="input" rows="2" placeholder="What I found today..." /></label>
        <label class="row" style="font-size:15px">
          <input v-model="q.showItems" type="checkbox" style="width:20px;height:20px">
          Let the customer see itemized prices
        </label>
      </div>

      <div class="row section-title">
        <span>Options ({{ q.options.length }})</span>
      </div>
      <div class="opts">
        <OptionEditor
          v-for="(o, i) in q.options" :key="o.id" :option="o" :index="i" :count="q.options.length"
          @remove="q.options.splice(i, 1)" @duplicate="q.options.splice(i + 1, 0, cloneOption(o))" @move="moveOption(i, $event)"
        />
        <button class="add-opt" @click="addingOption = true">
          <span>+</span>Add option
        </button>
      </div>

      <div class="section-title">Optional extras</div>
      <div class="card" style="padding:6px 14px">
        <div v-for="(a, i) in q.addOns" :key="a.id" class="extra">
          <input v-model="a.name" class="input bare" style="flex:1" placeholder="Extra">
          <div class="money-in">
            <span>$</span>
            <input :value="a.price" class="input tabular" inputmode="decimal" @input="a.price = Number(($event.target as HTMLInputElement).value) || 0">
          </div>
          <label class="pre" title="Pre-tick for the customer"><input v-model="a.selected" type="checkbox"> on</label>
          <button class="btn ghost sm icon danger" @click="q.addOns.splice(i, 1)">✕</button>
        </div>
        <button class="btn ghost sm" style="padding-left:0;margin:6px 0" @click="addingExtra = true">+ Extra</button>
      </div>

      <div class="row" style="margin-top:28px;gap:8px">
        <button class="btn" @click="dup">Duplicate quote</button>
        <span class="spacer" />
        <button class="btn danger" @click="remove">Delete</button>
      </div>
    </div>

    <!-- Add-option sheet -->
    <div v-if="addingOption" class="sheet-backdrop" @click.self="addingOption = false">
      <div class="sheet">
        <div class="grab" />
        <div class="row" style="margin-bottom:6px">
          <h2 style="font-size:19px">Add option</h2>
          <span class="spacer" />
          <button class="btn ghost sm" @click="addOption()">Blank option</button>
        </div>
        <template v-for="t in state.templates" :key="t.id">
          <div class="section-title" style="margin-top:14px">{{ t.name }}</div>
          <button v-for="o in t.options" :key="o.id" class="pick-row" @click="addOption(o)">
            <span><span class="muted" style="font-size:12px;font-weight:700;text-transform:uppercase">{{ o.tier }}</span><br><strong>{{ o.name }}</strong></span>
            <span class="tabular" style="font-weight:700">{{ money(o.items.reduce((s, i) => s + i.qty * i.price, 0)) }}</span>
          </button>
        </template>
      </div>
    </div>

    <CatalogPicker v-if="addingExtra" title="Add optional extra" @pick="addExtra" @close="addingExtra = false" />
    <div v-if="toast" class="toast">{{ toast }}</div>
  </div>
  <div v-else class="page"><p>Quote not found. <NuxtLink to="/" style="color:var(--blue)">Back to quotes</NuxtLink></p></div>
</template>

<style scoped>
.opts { display: grid; grid-template-columns: repeat(auto-fill, minmax(330px, 1fr)); gap: 12px; }
@media (max-width: 400px) { .opts { grid-template-columns: 1fr; } }
.add-opt {
  min-height: 140px; border: 2px dashed var(--line); border-radius: var(--radius); background: transparent;
  color: var(--blue); font-weight: 700; font-size: 16px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px;
}
.add-opt span { font-size: 32px; line-height: 1; }
.approved { margin-top: 14px; padding: 14px 16px; display: flex; align-items: center; gap: 12px; border-left: 5px solid var(--green); }
.approved img { height: 54px; margin-left: auto; }
.extra { display: flex; align-items: center; gap: 6px; padding: 6px 0; border-bottom: 1px solid var(--line); }
.money-in { position: relative; width: 96px; }
.money-in span { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: var(--ink-3); font-size: 14px; }
.money-in .input { padding-left: 20px; text-align: right; }
.pre { display: flex; align-items: center; gap: 4px; font-size: 13px; color: var(--ink-3); }
.pick-row {
  width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 12px; text-align: left;
  background: none; border: 0; border-bottom: 1px solid var(--line); padding: 10px 4px; font-size: 15px;
}
.pick-row:active { background: var(--bg); }
</style>
