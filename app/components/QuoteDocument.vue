<script setup lang="ts">
// The customer-facing quote. Used on-device (hand the iPad over) and from a
// shared link. It only ever receives SharedQuote, which has no costs in it.
//
// Layout choices, from pricing-page research:
// - One recommended option, made visually dominant (navy card + ribbon) and
//   pre-selected. On phones the carousel opens centred on it.
// - Value first: tier, name and pitch above the price; itemised breakdown is
//   one tap away rather than in the way.
// - Optional extras in their own block after the main choice.
// - Trust (rating, who prepared it) and one clear action in the sticky bar.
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
const recommended = q.value.o.find((o) => o.badge)
const preselect = recommended ?? (q.value.o.length === 3 ? q.value.o[1] : q.value.o[0])
const selectedId = ref<string | undefined>(props.approved?.optionId ?? preselect?.id)
const addOnSel = reactive<Record<string, boolean>>(Object.fromEntries(q.value.a.map((a) => [a.id, a.selected])))
const openItems = reactive<Record<string, boolean>>({})

const selected = computed(() => q.value.o.find((o) => o.id === selectedId.value))
const addOnTotal = computed(() => q.value.a.filter((a) => addOnSel[a.id]).reduce((s, a) => s + a.price, 0))
const total = computed(() => (selected.value ? itemsTotal(selected.value.items) : 0) + addOnTotal.value)

const fmtDate = (d: Date) => d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
const validUntil = computed(() => {
  const d = new Date(q.value.d)
  d.setDate(d.getDate() + (q.value.b.validDays || 30))
  return fmtDate(d)
})
const issued = computed(() => fmtDate(new Date(q.value.d)))
const tel = computed(() => 'tel:' + q.value.b.phone.replace(/[^\d+]/g, ''))
const dollars = (n: number) => money(n).replace('$', '')

// --- phone carousel: open on the recommended card, track which card is in view ---
const track = ref<HTMLElement>()
const inView = ref(0)
onMounted(() => {
  const el = track.value
  if (!el || getComputedStyle(el).display !== 'flex') return
  const i = q.value.o.findIndex((o) => o.id === selectedId.value)
  const card = el.children[i] as HTMLElement | undefined
  if (card) el.scrollLeft = card.offsetLeft - (el.clientWidth - card.clientWidth) / 2
  inView.value = Math.max(0, i)
})
function onScroll() {
  const el = track.value!
  const mid = el.scrollLeft + el.clientWidth / 2
  let best = 0, dist = Infinity
  Array.from(el.children).forEach((c, i) => {
    const h = c as HTMLElement
    const d = Math.abs(h.offsetLeft + h.clientWidth / 2 - mid)
    if (d < dist) { dist = d; best = i }
  })
  inView.value = best
}
function choose(id: string) {
  if (!props.approved) selectedId.value = id
}

// --- approval ---
const showSign = ref(false)
const signedName = ref(q.value.c.name)
const pad = ref<{ toDataURL: () => string | undefined, clear: () => void, empty: boolean }>()
const canConfirm = computed(() => signedName.value.trim().length > 1 && (props.mode === 'link' || (pad.value && !pad.value.empty)))

function confirm() {
  if (!selected.value) return
  showSign.value = false
  emit('approve', {
    optionId: selected.value.id,
    addOnIds: q.value.a.filter((a) => addOnSel[a.id]).map((a) => a.id),
    total: total.value,
    signedName: signedName.value.trim(),
    signature: props.mode === 'device' ? pad.value?.toDataURL() : undefined,
  })
}
</script>

<template>
  <div class="doc">
    <header class="hero">
      <div class="wrap top">
        <div class="brand">
          <img src="/icon.svg" alt="" width="42" height="42">
          <div>
            <div class="brand-name">{{ q.b.businessName }}</div>
            <div class="brand-sub">{{ q.b.website }}<template v-if="q.b.license"> · Lic. {{ q.b.license }}</template></div>
          </div>
        </div>
        <div class="row" style="gap:12px">
          <div class="meta">
            <div class="qnum">Quote #{{ q.n }}</div>
            <div>{{ issued }}</div>
          </div>
          <slot name="corner" />
        </div>
      </div>

      <div class="wrap headline">
        <div class="eyebrow">{{ q.c.name ? `Prepared for ${q.c.name}` : 'Your quote' }}</div>
        <h1>{{ q.t }}</h1>
        <div v-if="q.c.address" class="addr">{{ q.c.address }}</div>
        <div class="trust">
          <span v-if="q.b.rating" class="pill"><span class="stars">★★★★★</span> {{ q.b.rating }}<template v-if="q.b.reviewCount"> · {{ q.b.reviewCount }} Google reviews</template></span>
          <span v-if="q.b.preparedBy" class="pill">Prepared by {{ q.b.preparedBy }}</span>
        </div>
      </div>
    </header>

    <main class="wrap body">
      <div v-if="approved" class="approved-banner">
        <div class="tick">✓</div>
        <div>
          <strong>Approved by {{ approved.signedName }}</strong>
          <div class="muted">{{ q.o.find(o => o.id === approved!.optionId)?.name }} · {{ money(approved.total) }} ·
            {{ new Date(approved.at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) }}</div>
        </div>
      </div>

      <div v-if="q.note" class="note">
        <div class="note-from">A note from {{ q.b.preparedBy || q.b.businessName }}</div>
        {{ q.note }}
      </div>

      <h2 v-if="q.o.length > 1" class="step"><span>1</span>{{ approved ? 'Your choice' : 'Choose your option' }}</h2>

      <div ref="track" class="options" :class="{ single: q.o.length === 1 }" @scroll.passive="onScroll">
        <article
          v-for="o in q.o" :key="o.id"
          class="opt" :class="{ sel: o.id === selectedId, rec: o.id === recommended?.id, dim: approved && o.id !== approved.optionId }"
          @click="choose(o.id)"
        >
          <div v-if="o.badge" class="ribbon">★ {{ o.badge }}</div>
          <div class="tier">{{ o.tier }}</div>
          <h3>{{ o.name }}</h3>
          <p v-if="o.tagline" class="tagline">{{ o.tagline }}</p>
          <div class="price tabular"><sup>$</sup>{{ dollars(itemsTotal(o.items)) }}</div>
          <ul class="features">
            <li v-for="(f, i) in o.features.filter(Boolean)" :key="i">
              <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><circle cx="10" cy="10" r="10" fill="currentColor" opacity=".15" /><path d="M6 10.4l2.6 2.6L14 7.6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              <span>{{ f }}</span>
            </li>
          </ul>
          <div v-if="q.si && o.items.length" class="items">
            <button class="items-toggle" @click.stop="openItems[o.id] = !openItems[o.id]">
              {{ openItems[o.id] ? 'Hide' : 'See' }} price breakdown <span :class="{ flip: openItems[o.id] }">⌄</span>
            </button>
            <table v-if="openItems[o.id]">
              <tr v-for="(it, i) in o.items" :key="i">
                <td>{{ it.name }}<span v-if="it.qty !== 1" class="x"> × {{ it.qty }}</span></td>
                <td class="tabular">{{ money(it.qty * it.price) }}</td>
              </tr>
            </table>
          </div>
          <div class="pick">
            <span class="radio" />{{ o.id === selectedId ? 'Selected' : 'Choose ' + o.name }}
          </div>
        </article>
      </div>
      <div v-if="q.o.length > 1" class="dots no-print">
        <span v-for="(o, i) in q.o" :key="o.id" :class="{ on: i === inView }" />
      </div>

      <section v-if="q.a.length" class="addons">
        <h2 class="step"><span>2</span>Add anything else?</h2>
        <label v-for="a in q.a" :key="a.id" class="addon" :class="{ on: addOnSel[a.id] }">
          <input v-model="addOnSel[a.id]" type="checkbox" :disabled="!!approved">
          <span class="box">✓</span>
          <span class="addon-text">
            <strong>{{ a.name }}</strong>
            <span v-if="a.description">{{ a.description }}</span>
          </span>
          <span class="addon-price tabular">+{{ money(a.price) }}</span>
        </label>
      </section>

      <section class="fine">
        <p v-if="q.b.terms">{{ q.b.terms }}</p>
        <p>Valid until {{ validUntil }}.</p>
        <p>Questions? Call <a :href="tel">{{ q.b.phone }}</a><template v-if="q.b.email"> or email <a :href="`mailto:${q.b.email}`">{{ q.b.email }}</a></template>.</p>
      </section>
    </main>

    <div v-if="!approved && selected" class="bar no-print">
      <div class="wrap bar-inner">
        <div class="bar-text">
          <div class="bar-label ellipsis">{{ selected.name }}<template v-if="addOnTotal"> + extras</template></div>
          <div class="bar-total tabular">{{ money(total) }}</div>
        </div>
        <a v-if="mode === 'link'" :href="tel" class="btn bar-call" aria-label="Call">
          <svg viewBox="0 0 24 24" width="20" height="20"><path d="M6.6 10.8a15.1 15.1 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1L6.6 10.8Z" fill="currentColor" /></svg>
        </a>
        <button class="btn green bar-cta" @click="showSign = true">Approve {{ money(total) }}</button>
      </div>
    </div>

    <div v-if="showSign" class="sheet-backdrop" @click.self="showSign = false">
      <div class="sheet">
        <div class="grab" />
        <div class="sheet-head"><h2>Approve your quote</h2><button class="btn ghost sm" @click="showSign = false">Cancel</button></div>
        <div class="summary-box">
          <div class="row"><span>{{ selected?.tier }} · {{ selected?.name }}</span><span class="spacer" /><span class="tabular">{{ money(selected ? itemsTotal(selected.items) : 0) }}</span></div>
          <div v-for="a in q.a.filter(x => addOnSel[x.id])" :key="a.id" class="row"><span>{{ a.name }}</span><span class="spacer" /><span class="tabular">{{ money(a.price) }}</span></div>
          <div class="row tot"><span>Total</span><span class="spacer" /><span class="tabular">{{ money(total) }}</span></div>
        </div>
        <label class="field" style="margin:16px 0 12px">
          <span>Your name</span>
          <input v-model="signedName" class="input" autocomplete="name" placeholder="Full name">
        </label>
        <template v-if="mode === 'device'">
          <div class="row" style="margin-bottom:6px">
            <span style="font-size:13px;font-weight:600;color:var(--ink-2)">Sign here</span>
            <span class="spacer" />
            <button class="btn ghost sm" @click="pad?.clear()">Clear</button>
          </div>
          <SignaturePad ref="pad" />
        </template>
        <p v-else class="muted" style="font-size:14px;margin:0">This opens a text to {{ q.b.phone }} with your approval. Just hit send.</p>
        <p class="muted" style="font-size:13px;margin:12px 0 0">By approving, you authorize {{ q.b.businessName }} to complete the work above.</p>
        <button class="btn green block" style="min-height:54px;margin-top:14px;font-size:17px" :disabled="!canConfirm" @click="confirm">
          {{ mode === 'device' ? 'Approve & sign' : 'Send approval' }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.doc { min-height: 100vh; background: var(--bg); }
.wrap { max-width: 1120px; margin: 0 auto; }

/* Hero: brand navy, with faint horizontal bands that read as garage door panels */
.hero {
  color: #fff;
  background:
    repeating-linear-gradient(180deg, transparent 0 46px, rgba(255, 255, 255, .035) 46px 48px),
    radial-gradient(900px 380px at 90% -20%, rgba(74, 144, 217, .45), transparent 65%),
    linear-gradient(165deg, var(--navy) 0%, var(--navy-ink) 100%);
  padding: calc(var(--safe-top) + 16px) 20px 30px;
}
.top { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.brand { display: flex; align-items: center; gap: 12px; }
.brand img { border-radius: 11px; box-shadow: 0 0 0 1px rgba(255, 255, 255, .18); }
.brand-name { font-weight: 700; font-size: 16px; }
.brand-sub { font-size: 13px; opacity: .65; }
.meta { text-align: right; font-size: 13px; opacity: .8; }
.qnum { font-weight: 700; font-size: 14px; }
.headline { margin-top: 34px; }
.eyebrow { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .1em; opacity: .65; }
.hero h1 { font-size: clamp(30px, 5.2vw, 46px); font-weight: 800; margin-top: 6px; letter-spacing: -.028em; line-height: 1.08; }
.addr { opacity: .7; margin-top: 6px; }
.trust { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 18px; }
.pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: rgba(255, 255, 255, .1); border: 1px solid rgba(255, 255, 255, .14); font-size: 13px; font-weight: 600; }
.stars { color: #fbbf24; letter-spacing: 1px; }

.body { padding: 26px 16px calc(var(--safe-bottom) + 130px); }
.note { background: #fff; border: 1px solid var(--line); border-radius: var(--radius); padding: 16px 18px; margin-bottom: 22px; line-height: 1.55; color: var(--ink-2); white-space: pre-line; }
.note-from { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--ink-3); margin-bottom: 4px; white-space: normal; }
.step { display: flex; align-items: center; gap: 10px; font-size: 18px; font-weight: 800; margin: 4px 2px 6px; }
.step span { width: 26px; height: 26px; border-radius: 50%; background: var(--navy); color: #fff; font-size: 13px; display: grid; place-items: center; }

/* Option cards */
.options { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 18px; align-items: stretch; padding: 22px 0 6px; }
.options.single { grid-template-columns: minmax(0, 520px); justify-content: center; }
.dots { display: none; }
@media (max-width: 720px) {
  .options:not(.single) {
    display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: 12px;
    margin: 0 -16px; padding: 22px 16px 10px; scrollbar-width: none;
  }
  .options::-webkit-scrollbar { display: none; }
  .options:not(.single) .opt { flex: 0 0 86%; scroll-snap-align: center; }
  .dots { display: flex; justify-content: center; gap: 6px; margin-top: 4px; }
  .dots span { width: 7px; height: 7px; border-radius: 4px; background: #cfd6e0; transition: all .2s; }
  .dots span.on { width: 20px; background: var(--navy); }
}

.opt {
  position: relative; background: #fff; border-radius: 22px; padding: 26px 22px 20px;
  border: 1px solid var(--line); box-shadow: var(--shadow); cursor: pointer;
  display: flex; flex-direction: column;
  transition: transform .2s ease, box-shadow .2s ease, border-color .2s ease, opacity .2s;
}
.opt.sel { border-color: var(--blue); box-shadow: 0 0 0 3px var(--blue), var(--shadow-lg); }
.opt.dim { opacity: .4; }
/* Recommended: inverted, slightly larger on wide screens */
.opt.rec { background: linear-gradient(170deg, #21456c 0%, var(--navy-ink) 100%); color: #fff; border-color: transparent; }
.opt.rec.sel { box-shadow: 0 0 0 3px var(--gold), var(--shadow-lg); }
@media (min-width: 721px) { .opt.rec { transform: scale(1.03); z-index: 1; } }

.ribbon {
  position: absolute; top: -13px; left: 50%; transform: translateX(-50%);
  background: linear-gradient(135deg, #fbbf24, var(--gold)); color: #3d2600;
  font-size: 12px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase;
  padding: 6px 14px; border-radius: 999px; box-shadow: 0 6px 16px rgba(245, 158, 11, .4); white-space: nowrap;
}
.tier { font-size: 12px; font-weight: 800; letter-spacing: .12em; text-transform: uppercase; color: var(--blue); }
.rec .tier { color: #8ec2ff; }
.opt h3 { font-size: 24px; font-weight: 800; margin-top: 4px; letter-spacing: -.02em; }
.tagline { color: var(--ink-2); margin: 6px 0 0; font-size: 15px; line-height: 1.4; }
.rec .tagline { color: rgba(255, 255, 255, .75); }
.price { font-size: 46px; font-weight: 800; letter-spacing: -.035em; margin: 18px 0 14px; color: var(--navy); line-height: 1; }
.price sup { font-size: 22px; vertical-align: top; position: relative; top: 4px; margin-right: 2px; font-weight: 700; }
.rec .price { color: #fff; }
.features { list-style: none; padding: 16px 0 0; margin: 0 0 14px; display: grid; gap: 10px; flex: 1; border-top: 1px solid var(--line-2); align-content: start; }
.rec .features { border-top-color: rgba(255, 255, 255, .12); }
.features li { display: flex; gap: 10px; align-items: flex-start; font-size: 15px; line-height: 1.38; }
.features svg { flex: 0 0 20px; color: var(--green); }
.rec .features svg { color: #5eead4; }

.items { margin-bottom: 12px; }
.items-toggle { background: none; border: 0; padding: 8px 0; min-height: 40px; color: var(--blue); font-weight: 600; font-size: 14px; }
.rec .items-toggle { color: #8ec2ff; }
.items-toggle span { display: inline-block; transition: transform .2s; }
.items-toggle .flip { transform: rotate(180deg); }
.items table { width: 100%; border-collapse: collapse; font-size: 14px; }
.items td { padding: 6px 0; color: var(--ink-2); vertical-align: top; border-top: 1px solid var(--line-2); }
.rec .items td { color: rgba(255, 255, 255, .8); border-top-color: rgba(255, 255, 255, .1); }
.items td:last-child { text-align: right; padding-left: 10px; white-space: nowrap; }
.x { opacity: .6; }

.pick {
  display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 50px; border-radius: 14px;
  background: var(--bg); font-weight: 700; color: var(--ink-2); transition: background .15s, color .15s;
}
.rec .pick { background: rgba(255, 255, 255, .1); color: #fff; }
.radio { width: 20px; height: 20px; border-radius: 50%; border: 2px solid currentColor; opacity: .6; transition: all .15s; }
.opt.sel .pick { background: var(--blue); color: #fff; }
.opt.rec.sel .pick { background: var(--gold); color: #3d2600; }
.opt.sel .radio { opacity: 1; background: #fff; border-color: #fff; box-shadow: inset 0 0 0 4px currentColor; }

/* Extras */
.addons { margin-top: 34px; }
.addons .step { margin-bottom: 14px; }
.addon {
  display: flex; align-items: center; gap: 14px; background: #fff; border-radius: 16px; padding: 16px;
  border: 1px solid var(--line); margin-bottom: 10px; cursor: pointer; transition: border-color .15s, box-shadow .15s;
}
.addon.on { border-color: var(--blue); box-shadow: 0 0 0 1px var(--blue); }
.addon input { position: absolute; opacity: 0; pointer-events: none; }
.box { flex: 0 0 26px; height: 26px; border-radius: 8px; border: 2px solid #c4ccd8; color: transparent; display: grid; place-items: center; font-weight: 900; font-size: 15px; transition: all .15s; }
.addon.on .box { background: var(--blue); border-color: var(--blue); color: #fff; }
.addon-text { flex: 1; display: grid; gap: 2px; font-size: 16px; }
.addon-text span { font-size: 14px; color: var(--ink-3); }
.addon-price { font-weight: 700; color: var(--navy); }

.fine { margin-top: 34px; color: var(--ink-3); font-size: 13px; line-height: 1.6; text-align: center; max-width: 560px; margin-left: auto; margin-right: auto; }
.fine p { margin: 4px 0; }
.fine a { color: var(--blue); font-weight: 600; }

.approved-banner { display: flex; gap: 14px; align-items: center; background: #fff; border-radius: var(--radius); border: 1px solid var(--line); padding: 16px 18px; margin-bottom: 22px; border-left: 5px solid var(--green); }
.tick { flex: 0 0 38px; height: 38px; border-radius: 50%; background: var(--green); color: #fff; display: grid; place-items: center; font-weight: 900; }

/* Sticky bar */
.bar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 30;
  padding: 12px 16px calc(var(--safe-bottom) + 12px);
  background: rgba(255, 255, 255, .92); backdrop-filter: saturate(180%) blur(18px); -webkit-backdrop-filter: saturate(180%) blur(18px);
  border-top: 1px solid var(--line);
}
.bar-inner { display: flex; align-items: center; gap: 10px; }
.bar-text { flex: 1; min-width: 0; }
.bar-label { font-size: 13px; color: var(--ink-3); font-weight: 600; }
.bar-total { font-size: 24px; font-weight: 800; letter-spacing: -.02em; color: var(--navy); }
.bar-cta { min-height: 54px; padding: 0 24px; font-size: 17px; border-radius: 14px; }
.bar-call { min-height: 54px; width: 54px; padding: 0; border-radius: 14px; color: var(--navy); }
@media (max-width: 380px) { .bar-total { font-size: 20px; } .bar-cta { padding: 0 16px; } }

.summary-box { background: var(--bg); border-radius: 14px; padding: 12px 14px; display: grid; gap: 6px; font-size: 15px; }
.summary-box .tot { border-top: 1px solid var(--line); padding-top: 8px; margin-top: 2px; font-weight: 800; font-size: 17px; }

@media print {
  .hero { padding-bottom: 22px; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .options { display: grid !important; grid-template-columns: repeat(3, 1fr) !important; }
  .opt { box-shadow: none; break-inside: avoid; transform: none !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .pick { display: none; }
}
</style>
