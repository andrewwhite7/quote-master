<script setup lang="ts">
// Torsion-spring calculator (#222). Tech-facing and internal; never shown to
// customers. Math lives in ~/utils/spring.
import { DOOR_HEIGHTS, DRUM_PRESETS, INSIDE_DIAMETERS, SPRING_CALIBRATION, WIRE_SIZES, balancedWeight, designTurns, evaluateSpring, formatFeet, isPositiveMeasure, pctOfNeed, sizeSprings, springsByWire, wireLabel } from '~/utils/spring'

const { showSpringCalculator } = useTrade()
if (!showSpringCalculator.value) await navigateTo('/')

const mode = ref<'size' | 'measure'>('size')
const weight = ref<number | null>(150)
const height = ref<number | null>(84)
const drum = ref<number | null>(4)
const count = ref<'both' | 1 | 2>('both')
const wire = ref<number>(0.2343)
const id = ref<number>(2)
const length = ref<number | null>(30)
const sizeId = ref<number | 'all'>(2)

const turns = computed(() => height.value && drum.value ? designTurns(height.value, drum.value) : 0)
const sizing = computed(() => {
  if (!isPositiveMeasure(weight.value) || !isPositiveMeasure(height.value) || !isPositiveMeasure(drum.value)) return null
  return sizeSprings(
    { weight: weight.value, height: height.value, drumDiameter: drum.value },
    { counts: count.value === 'both' ? [2, 1] : [count.value], insideDiameters: sizeId.value === 'all' ? INSIDE_DIAMETERS : [sizeId.value] },
  )
})
const wireList = computed(() => sizing.value ? springsByWire(sizing.value.options) : { rows: [], belowFloor: false })
const measured = computed(() => {
  if (!isPositiveMeasure(length.value) || !isPositiveMeasure(turns.value) || !isPositiveMeasure(drum.value)) return null
  const r = evaluateSpring({ wire: wire.value, insideDiameter: id.value, length: length.value }, turns.value)
  if (!isPositiveMeasure(r.ippt)) return null
  return { ...r, one: Math.round(balancedWeight(r.ippt, drum.value, turns.value)), two: Math.round(balancedWeight(r.ippt * 2, drum.value, turns.value)) }
})
const nonPositive = (n: number | null) => typeof n === 'number' && Number.isFinite(n) && n <= 0
const weightHint = computed(() => nonPositive(weight.value) ? 'Enter a door weight greater than 0.' : '')
const lengthHint = computed(() => nonPositive(length.value) ? 'Enter a spring length greater than 0.' : '')
const cyc = (n: number) => n < 1000 ? 'Under 1,000' : n >= SPRING_CALIBRATION.maxCycles ? `${SPRING_CALIBRATION.maxCycles.toLocaleString()}+` : n.toLocaleString()
const fmt = (n: number) => String(Number(n.toFixed(3)))
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="large-title">Spring calculator</h1>
    <p class="muted" style="font-size:13px;margin:0 4px 12px">
      Torsion springs for sectional doors. A guide only: verify against your spring chart before ordering or installing.
    </p>

    <div class="seg" role="group" aria-label="Calculator mode">
      <button type="button" :class="{ on: mode === 'size' }" :aria-pressed="mode === 'size'" @click="mode = 'size'">Find springs</button>
      <button type="button" :class="{ on: mode === 'measure' }" :aria-pressed="mode === 'measure'" @click="mode = 'measure'">Measure spring</button>
    </div>

    <div class="list" style="margin-top:12px">
      <label v-if="mode === 'size'" class="list-row"><span class="grow">Door weight (lb)</span><input v-model.number="weight" type="number" inputmode="decimal" class="num" min="1"></label>
      <p v-if="mode === 'size' && weightHint" class="muted hint" role="status">{{ weightHint }}</p>
      <label class="list-row">
        <span class="grow">Door height (ft)</span>
        <select v-model.number="height" class="num"><option v-for="h in DOOR_HEIGHTS" :key="h" :value="h">{{ formatFeet(h) }}</option></select>
      </label>
      <label class="list-row">
        <span class="grow">Drum diameter (in)</span>
        <select v-model.number="drum" class="num"><option v-for="d in DRUM_PRESETS" :key="d.diameter" :value="d.diameter">{{ d.label }}</option></select>
      </label>
      <template v-if="mode === 'size'">
        <label class="list-row">
          <span class="grow">Springs</span>
          <select v-model="count" class="num"><option value="both">One or two</option><option :value="2">Two</option><option :value="1">One</option></select>
        </label>
        <label class="list-row">
          <span class="grow">Inside diameter (ID)</span>
          <select v-model="sizeId" class="num"><option v-for="i in INSIDE_DIAMETERS" :key="i" :value="i">{{ i }}"</option><option value="all">All standard</option></select>
        </label>
      </template>
      <template v-else>
        <label class="list-row"><span class="grow">Wire size (in)</span><select v-model.number="wire" class="num"><option v-for="w in WIRE_SIZES" :key="w" :value="w">{{ wireLabel(w) }}</option></select></label>
        <label class="list-row"><span class="grow">Inside diameter (in)</span><select v-model.number="id" class="num"><option v-for="i in INSIDE_DIAMETERS" :key="i" :value="i">{{ i }}</option></select></label>
        <label class="list-row"><span class="grow">Length (in)</span><input v-model.number="length" type="number" inputmode="decimal" class="num" min="1" step="0.25"></label>
        <p v-if="lengthHint" class="muted hint" role="status">{{ lengthHint }}</p>
      </template>
    </div>

    <template v-if="mode === 'size' && sizing">
      <p class="muted" style="margin:12px 4px">Wind {{ sizing.turns }} turns. The door needs {{ sizing.requiredIppt }} IPPT in total.</p>
      <p v-if="wireList.belowFloor" class="muted" style="margin:0 4px 12px">No spring reaches 10,000 estimated cycles for this door. Showing the longest-lived option available.</p>
      <p v-else-if="wireList.rows.length" class="muted" style="margin:0 4px 12px">Smallest wire first (about 10K cycles) up to the largest wire (100K+).</p>
      <div class="list">
        <div v-for="o in wireList.rows" :key="`${o.count}-${o.insideDiameter}-${o.wire}`" class="list-row" style="min-height:44px">
          <span class="grow">
            <strong>{{ o.count === 2 ? 'Pair' : 'Single' }} · {{ wireLabel(o.wire) }} × {{ o.insideDiameter }} × {{ fmt(o.length) }}"</strong>
            <div class="sub spring-sub">{{ o.ippt }} IPPT each · {{ o.winds.join(' + ') }} wind · {{ pctOfNeed(o.matchPct) }}% of need</div>
          </span>
          <span class="cycles">{{ cyc(o.cycles) }}<div class="sub">est. cycles</div></span>
        </div>
        <div v-if="!wireList.rows.length" class="list-row" style="min-height:44px">
          <span class="grow sub spring-sub">No standard spring fits at this ID. Try another ID or All standard.</span>
        </div>
      </div>
    </template>

    <div v-if="mode === 'measure' && measured" class="list" style="margin-top:12px">
      <div class="list-row"><span class="grow">Torque per turn</span><strong>{{ measured.ippt }} IPPT</strong></div>
      <div class="list-row"><span class="grow">Wind {{ turns }} turns: cycle life (estimate)</span><strong>{{ cyc(measured.cycles) }}</strong></div>
      <div class="list-row"><span class="grow">Balances a door of (single spring)</span><strong>{{ measured.one }} lb</strong></div>
      <div class="list-row"><span class="grow">Balances a door of (matched pair)</span><strong>{{ measured.two }} lb</strong></div>
    </div>
  </div>
</template>

<style scoped>
.num { width: 120px; min-height: 44px; text-align: right; background: transparent; color: inherit; font: inherit; }
.hint { margin: 8px 4px 0; font-size: 13px; }
.list-row .sub.spring-sub { white-space: normal; overflow: visible; text-overflow: clip; }
.cycles { text-align: right; font-weight: 600; }
</style>
