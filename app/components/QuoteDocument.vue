<script setup lang="ts">
// The customer-facing quote. Used on-device (hand the iPad over) and from a
// shared link. It only ever receives SharedQuote, which has no costs in it.
import type { SharedQuote } from '~/utils/types'
import { money, itemsTotal } from '~/utils/helpers'

const props = defineProps<{
  quote: SharedQuote
  /** 'device': sign on screen. 'link': approval is texted back to the business. */
  mode: 'device' | 'link'
  approved?: { optionId: string, signedName: string, at: string, total: number } | null
}>()

const emit = defineEmits<{
  approve: [payload: { optionId: string, addOnIds: string[], total: number, signedName: string, signature?: string }]
}>()

const q = computed(() => props.quote)
const initial = q.value.o.find((o) => o.badge) ?? q.value.o[0]
const selectedId = ref<string | undefined>(props.approved?.optionId ?? initial?.id)
const addOnSel = reactive<Record<string, boolean>>(Object.fromEntries(q.value.a.map((a) => [a.id, a.selected])))
const openItems = reactive<Record<string, boolean>>({})

const selected = computed(() => q.value.o.find((o) => o.id === selectedId.value))
const addOnTotal = computed(() => q.value.a.filter((a) => addOnSel[a.id]).reduce((s, a) => s + a.price, 0))
const total = computed(() => (selected.value ? itemsTotal(selected.value.items) : 0) + addOnTotal.value)

const validUntil = computed(() => {
  const d = new Date(q.value.d)
  d.setDate(d.getDate() + (q.value.b.validDays || 30))
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
})
const issued = computed(() => new Date(q.value.d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }))
const firstName = computed(() => q.value.c.name.trim().split(/\s+/)[0] || '')
const tel = computed(() => 'tel:' + q.value.b.phone.replace(/[^\d+]/g, ''))

function choose(id: string) {
  if (props.approved) return
  selectedId.value = id
}

// --- approval ---
const showSign = ref(false)
const signedName = ref(q.value.c.name)
const pad = ref<{ toDataURL: () => string | undefined, clear: () => void, empty: boolean }>()
const canConfirm = computed(() => signedName.value.trim().length > 1 && (props.mode === 'link' || (pad.value && !pad.value.empty)))

function confirm() {
  if (!selected.value) return
  const payload = {
    optionId: selected.value.id,
    addOnIds: q.value.a.filter((a) => addOnSel[a.id]).map((a) => a.id),
    total: total.value,
    signedName: signedName.value.trim(),
    signature: props.mode === 'device' ? pad.value?.toDataURL() : undefined,
  }
  showSign.value = false
  emit('approve', payload)
}
</script>

<template>
  <div class="doc">
    <!-- Header -->
    <header class="hero">
      <div class="hero-inner">
        <div class="brand">
          <img src="/icon.svg" alt="" width="44" height="44">
          <div>
            <div class="brand-name">{{ q.b.businessName }}</div>
            <div class="brand-sub">{{ q.b.website }}<template v-if="q.b.license"> · Lic. {{ q.b.license }}</template></div>
          </div>
        </div>
        <div class="row" style="gap:14px">
          <div class="hero-meta">
            <div class="qnum">Quote #{{ q.n }}</div>
            <div>{{ issued }}</div>
          </div>
          <slot name="corner" />
        </div>
      </div>
      <div class="hero-inner hero-title">
        <div>
          <div class="eyebrow">{{ firstName ? `Prepared for ${q.c.name}` : 'Your quote' }}</div>
          <h1>{{ q.t }}</h1>
          <div v-if="q.c.address" class="addr">{{ q.c.address }}</div>
        </div>
      </div>
    </header>

    <main class="body">
      <p v-if="q.note" class="note">{{ q.note }}</p>

      <!-- Approved banner -->
      <div v-if="approved" class="approved-banner">
        <div class="tick">✓</div>
        <div>
          <strong>Approved by {{ approved.signedName }}</strong>
          <div>{{ q.o.find(o => o.id === approved!.optionId)?.name }} · {{ money(approved.total) }} ·
            {{ new Date(approved.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }}</div>
        </div>
      </div>

      <h2 v-if="q.o.length > 1 && !approved" class="choose">Choose your option</h2>

      <div class="options" :class="{ single: q.o.length === 1, many: q.o.length >= 4 }">
        <article
          v-for="o in q.o" :key="o.id"
          class="opt" :class="{ sel: o.id === selectedId, pop: !!o.badge, dim: approved && o.id !== approved.optionId }"
          @click="choose(o.id)"
        >
          <div v-if="o.badge" class="ribbon">{{ o.badge }}</div>
          <div class="opt-head">
            <div class="tier">{{ o.tier }}</div>
            <h3>{{ o.name }}</h3>
            <p v-if="o.tagline" class="tagline">{{ o.tagline }}</p>
          </div>
          <div class="price tabular">{{ money(itemsTotal(o.items)) }}</div>
          <ul class="features">
            <li v-for="(f, i) in o.features" :key="i">
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="currentColor" opacity=".14" /><path d="M6 10.4l2.6 2.6L14 7.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              <span>{{ f }}</span>
            </li>
          </ul>
          <div v-if="q.si && o.items.length" class="items">
            <button class="items-toggle" @click.stop="openItems[o.id] = !openItems[o.id]">
              {{ openItems[o.id] ? 'Hide' : 'See' }} itemized price
              <span :class="{ flip: openItems[o.id] }">⌄</span>
            </button>
            <table v-if="openItems[o.id]">
              <tr v-for="(it, i) in o.items" :key="i">
                <td>{{ it.name }}<span v-if="it.qty !== 1" class="muted"> × {{ it.qty }}</span></td>
                <td class="tabular">{{ money(it.qty * it.price) }}</td>
              </tr>
            </table>
          </div>
          <div class="pick">
            <span class="radio" />
            {{ o.id === selectedId ? 'Selected' : 'Select' }}
          </div>
        </article>
      </div>

      <!-- Add-ons -->
      <section v-if="q.a.length" class="addons">
        <h2 class="choose">Recommended extras</h2>
        <label v-for="a in q.a" :key="a.id" class="addon" :class="{ on: addOnSel[a.id] }">
          <input v-model="addOnSel[a.id]" type="checkbox" :disabled="!!approved">
          <span class="box">✓</span>
          <span class="addon-text">
            <strong>{{ a.name }}</strong>
            <span v-if="a.description" class="muted">{{ a.description }}</span>
          </span>
          <span class="addon-price tabular">+{{ money(a.price) }}</span>
        </label>
      </section>

      <section class="fine">
        <p v-if="q.b.terms">{{ q.b.terms }}</p>
        <p>This quote is valid until {{ validUntil }}.</p>
        <p>Questions? Call <a :href="tel">{{ q.b.phone }}</a><template v-if="q.b.email"> or email <a :href="`mailto:${q.b.email}`">{{ q.b.email }}</a></template>.</p>
      </section>
    </main>

    <!-- Sticky total bar -->
    <div v-if="!approved && selected" class="bar no-print">
      <div class="bar-inner">
        <div class="bar-text">
          <div class="bar-label">{{ selected.name }}<template v-if="addOnTotal"> + extras</template></div>
          <div class="bar-total tabular">{{ money(total) }}</div>
        </div>
        <a v-if="mode === 'link'" :href="tel" class="btn bar-call">Call</a>
        <button class="btn bar-cta" @click="showSign = true">Approve</button>
      </div>
    </div>

    <!-- Sign sheet -->
    <div v-if="showSign" class="sheet-backdrop" @click.self="showSign = false">
      <div class="sheet">
        <div class="grab" />
        <h2 style="font-size:22px">Approve {{ selected?.name }}</h2>
        <p class="muted" style="margin:6px 0 16px">
          Total {{ money(total) }}. By approving you authorize {{ q.b.businessName }} to complete this work.
        </p>
        <label class="field" style="margin-bottom:12px">
          <span>Your name</span>
          <input v-model="signedName" class="input" autocomplete="name" placeholder="Full name">
        </label>
        <template v-if="mode === 'device'">
          <div class="row" style="margin-bottom:4px">
            <span class="muted" style="font-size:12px;font-weight:600">Sign below</span>
            <span class="spacer" />
            <button class="btn ghost sm" @click="pad?.clear()">Clear</button>
          </div>
          <SignaturePad ref="pad" />
        </template>
        <p v-else class="muted" style="font-size:14px">This opens a text message to {{ q.b.phone }} with your approval. Just hit send.</p>
        <button class="btn primary" style="width:100%;min-height:52px;margin-top:16px;font-size:17px" :disabled="!canConfirm" @click="confirm">
          {{ mode === 'device' ? 'Approve & sign' : 'Send approval' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.doc { min-height: 100vh; background: var(--bg); }

.hero {
  color: #fff;
  background:
    radial-gradient(1200px 400px at 85% -10%, rgba(74, 144, 217, .55), transparent 60%),
    linear-gradient(160deg, var(--navy) 0%, var(--navy-2) 100%);
  padding: calc(var(--safe-top) + 18px) 20px 32px;
}
.hero-inner { max-width: 1100px; margin: 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand img { border-radius: 10px; box-shadow: 0 0 0 1px rgba(255, 255, 255, .15); }
.brand-name { font-weight: 700; font-size: 16px; }
.brand-sub { font-size: 13px; opacity: .7; }
.hero-meta { text-align: right; font-size: 13px; opacity: .85; }
.qnum { font-weight: 700; font-size: 14px; opacity: 1; }
.hero-title { margin-top: 36px; }
.eyebrow { font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: .08em; opacity: .7; }
.hero h1 { font-size: clamp(28px, 5vw, 44px); font-weight: 800; margin-top: 6px; letter-spacing: -.02em; }
.addr { opacity: .75; margin-top: 4px; }

.body { max-width: 1100px; margin: 0 auto; padding: 24px 16px calc(var(--safe-bottom) + 120px); }
.note { background: #fff; border-radius: var(--radius); box-shadow: var(--shadow); padding: 16px 18px; margin: 0 0 20px; line-height: 1.5; color: var(--ink-2); white-space: pre-line; }
.choose { font-size: 15px; font-weight: 700; color: var(--ink-2); margin: 4px 4px 18px; }

.options { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; align-items: stretch; padding-top: 12px; }
.options.single { grid-template-columns: minmax(0, 520px); justify-content: center; }
@media (max-width: 720px) {
  .options:not(.single) {
    display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: 12px;
    margin: 0 -16px; padding: 14px 16px 18px; scrollbar-width: none;
  }
  .options::-webkit-scrollbar { display: none; }
  .options:not(.single) .opt { flex: 0 0 84%; scroll-snap-align: center; }
}

.opt {
  position: relative; background: #fff; border-radius: 20px; padding: 22px 20px 18px;
  box-shadow: var(--shadow); border: 2px solid transparent; cursor: pointer;
  display: flex; flex-direction: column; transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease;
}
.opt:hover { box-shadow: var(--shadow-lg); }
.opt.sel { border-color: var(--blue); box-shadow: 0 0 0 4px rgba(59, 130, 214, .14), var(--shadow-lg); transform: translateY(-2px); }
.opt.dim { opacity: .45; }
.ribbon {
  position: absolute; top: -12px; left: 50%; transform: translateX(-50%);
  background: linear-gradient(135deg, #f7b955, var(--gold)); color: #3d2600;
  font-size: 12px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase;
  padding: 5px 12px; border-radius: 999px; box-shadow: 0 4px 12px rgba(242, 169, 59, .35); white-space: nowrap;
}
.tier { font-size: 12px; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; color: var(--blue); }
.opt h3 { font-size: 22px; font-weight: 800; margin-top: 4px; }
.tagline { color: var(--ink-2); margin: 6px 0 0; font-size: 15px; line-height: 1.4; }
.price { font-size: 40px; font-weight: 800; letter-spacing: -.03em; margin: 16px 0 8px; color: var(--navy); }
.features { list-style: none; padding: 0; margin: 4px 0 12px; display: grid; gap: 9px; flex: 1; }
.features li { display: flex; gap: 10px; align-items: flex-start; font-size: 15px; line-height: 1.35; }
.features svg { flex: 0 0 18px; color: var(--green); margin-top: 1px; }

.items { border-top: 1px solid var(--line); padding-top: 8px; margin-bottom: 10px; }
.items-toggle { background: none; border: 0; padding: 4px 0; color: var(--blue); font-weight: 600; font-size: 14px; }
.items-toggle span { display: inline-block; transition: transform .2s; }
.items-toggle .flip { transform: rotate(180deg); }
.items table { width: 100%; border-collapse: collapse; font-size: 14px; margin-top: 4px; }
.items td { padding: 5px 0; color: var(--ink-2); vertical-align: top; }
.items td:last-child { text-align: right; padding-left: 10px; white-space: nowrap; }

.pick {
  display: flex; align-items: center; justify-content: center; gap: 8px; height: 46px; border-radius: 12px;
  background: var(--bg); font-weight: 700; color: var(--ink-2); transition: background .15s, color .15s;
}
.radio { width: 18px; height: 18px; border-radius: 50%; border: 2px solid var(--ink-3); transition: all .15s; }
.opt.sel .pick { background: var(--blue); color: #fff; }
.opt.sel .radio { border-color: #fff; box-shadow: inset 0 0 0 3px var(--blue); background: #fff; }

.addons { margin-top: 28px; }
.addon {
  display: flex; align-items: center; gap: 14px; background: #fff; border-radius: 14px; padding: 14px 16px;
  box-shadow: var(--shadow); margin-bottom: 10px; cursor: pointer; border: 2px solid transparent; transition: border-color .15s;
}
.addon.on { border-color: var(--blue); }
.addon input { position: absolute; opacity: 0; pointer-events: none; }
.box {
  flex: 0 0 24px; height: 24px; border-radius: 7px; border: 2px solid var(--ink-3); color: transparent;
  display: grid; place-items: center; font-weight: 900; font-size: 14px; transition: all .15s;
}
.addon.on .box { background: var(--blue); border-color: var(--blue); color: #fff; }
.addon-text { flex: 1; display: grid; gap: 2px; font-size: 15px; }
.addon-text .muted { font-size: 13px; }
.addon-price { font-weight: 700; }

.fine { margin-top: 28px; color: var(--ink-3); font-size: 13px; line-height: 1.55; text-align: center; }
.fine p { margin: 4px 0; }
.fine a { color: var(--blue); font-weight: 600; }

.approved-banner {
  display: flex; gap: 14px; align-items: center; background: #fff; border-radius: var(--radius);
  box-shadow: var(--shadow); padding: 16px 18px; margin-bottom: 20px; border-left: 5px solid var(--green);
}
.tick { width: 36px; height: 36px; border-radius: 50%; background: var(--green); color: #fff; display: grid; place-items: center; font-weight: 900; }

.bar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 30;
  padding: 12px 16px calc(var(--safe-bottom) + 12px);
  background: rgba(255, 255, 255, .9); backdrop-filter: saturate(180%) blur(16px); -webkit-backdrop-filter: saturate(180%) blur(16px);
  border-top: 1px solid var(--line);
}
.bar-inner { max-width: 1100px; margin: 0 auto; display: flex; align-items: center; gap: 10px; }
.bar-text { flex: 1; min-width: 0; }
.bar-label { font-size: 13px; color: var(--ink-3); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.bar-total { font-size: 26px; font-weight: 800; letter-spacing: -.02em; color: var(--navy); }
.bar-cta { min-height: 52px; padding: 0 28px; font-size: 17px; border: 0; color: #fff; background: linear-gradient(135deg, var(--green), #188a5c); box-shadow: 0 6px 18px rgba(31, 157, 107, .35); }
.bar-call { min-height: 52px; }

@media print {
  .hero { padding-bottom: 24px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .body { margin-top: 16px; }
  .options { display: grid !important; grid-template-columns: repeat(3, 1fr) !important; }
  .opt { box-shadow: none; border: 1px solid var(--line); break-inside: avoid; }
  .pick { display: none; }
}
</style>
