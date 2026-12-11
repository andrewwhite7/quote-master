<script setup lang="ts">
// Torsion-spring calculator (#222). Tech-facing and internal; never shown to
// customers. Math lives in ~/utils/spring.
import { DRUM_PRESETS, INSIDE_DIAMETERS, SPRING_CALIBRATION, WIRE_SIZES, balancedWeight, designTurns, evaluateSpring, sizeSprings } from '~/utils/spring'

const mode = ref<'size' | 'measure'>('size')
const weight = ref<number | null>(150)
const height = ref<number | null>(84)
const drum = ref<number | null>(4)
const count = ref<'both' | 1 | 2>('both')
const targetCycles = ref<number | null>(10000)
const wire = ref<number>(0.234)
const id = ref<number>(2)
const length = ref<number | null>(30)
const showAll = ref(false)
const largeIds = ref(false)

const turns = computed(() => height.value && drum.value ? designTurns(height.value, drum.value) : 0)
const sizing = computed(() => {
  if (!weight.value || !height.value || !drum.value) return null
  return sizeSprings(
    { weight: weight.value, height: height.value, drumDiameter: drum.value },
    { counts: count.value === 'both' ? [2, 1] : [count.value], targetCycles: targetCycles.value || undefined, insideDiameters: largeIds.value ? INSIDE_DIAMETERS : undefined },
  )
})
const shown = computed(() => sizing.value ? (showAll.value ? sizing.value.options : sizing.value.options.slice(0, 12)) : [])
const measured = computed(() => {
  if (!length.value || !turns.value || !drum.value) return null
  const r = evaluateSpring({ wire: wire.value, insideDiameter: id.value, length: length.value }, turns.value)
  return { ...r, one: Math.round(balancedWeight(r.ippt, drum.value, turns.value)), two: Math.round(balancedWeight(r.ippt * 2, drum.value, turns.value)) }
})
const cyc = (n: number) => n < 1000 ? 'Under 1,000' : n >= SPRING_CALIBRATION.maxCycles ? `${SPRING_CALIBRATION.maxCycles.toLocaleString()}+` : n.toLocaleString()
const fmt = (n: number) => String(Number(n.toFixed(3)))
</script>

<template>
  <div class="page" style="padding-top:calc(var(--safe-top) + 16px)">
    <h1 class="large-title">Spring calculator</h1>
    <p class="muted" style="font-size:13px;margin:0 4px 12px">
      Torsion springs for sectional doors. Cycle counts are estimates and not yet calibrated. A guide only: check the result against your spring chart before you order or install.
    </p>

    <div class="seg" role="group" aria-label="Calculator mode">
      <button type="button" :class="{ on: mode === 'size' }" :aria-pressed="mode === 'size'" @click="mode = 'size'">Find springs</button>
      <button type="button" :class="{ on: mode === 'measure' }" :aria-pressed="mode === 'measure'" @click="mode = 'measure'">Measure spring</button>
    </div>

    <div class="list" style="margin-top:12px">
      <label v-if="mode === 'size'" class="list-row"><span class="grow">Door weight (lb)</span><input v-model.number="weight" type="number" inputmode="decimal" class="num" min="1"></label>
      <label class="list-row"><span class="grow">Door height (in)</span><input v-model.number="height" type="number" inputmode="decimal" class="num" min="1"></label>
      <label class="list-row">
        <span class="grow">Drum diameter (in)</span>
        <select v-model.number="drum" class="num"><option v-for="d in DRUM_PRESETS" :key="d.diameter" :value="d.diameter">{{ d.label }}</option></select>
      </label>
      <template v-if="mode === 'size'">
        <label class="list-row">
          <span class="grow">Springs</span>
          <select v-model="count" class="num"><option value="both">One or two</option><option :value="2">Two</option><option :value="1">One</option></select>
        </label>
        <label class="list-row"><span class="grow">Target cycles</span><input v-model.number="targetCycles" type="number" inputmode="numeric" class="num" min="0" step="5000"></label>
        <label class="list-row" style="min-height:44px"><span class="grow">Include 2.625" and 3.75" IDs</span><input v-model="largeIds" type="checkbox" style="width:24px;height:24px"></label>
      </template>
      <template v-else>
        <label class="list-row"><span class="grow">Wire size (in)</span><select v-model.number="wire" class="num"><option v-for="w in WIRE_SIZES" :key="w" :value="w">{{ w.toFixed(3) }}</option></select></label>
        <label class="list-row"><span class="grow">Inside diameter (in)</span><select v-model.number="id" class="num"><option v-for="i in INSIDE_DIAMETERS" :key="i" :value="i">{{ i }}</option></select></label>
        <label class="list-row"><span class="grow">Length (in)</span><input v-model.number="length" type="number" inputmode="decimal" class="num" min="1" step="0.25"></label>
      </template>
    </div>

    <template v-if="mode === 'size' && sizing">
      <p class="muted" style="margin:12px 4px">Wind {{ sizing.turns }} turns. The door needs {{ sizing.requiredIppt }} IPPT in total.</p>
      <div v-if="!shown.length" class="list"><div class="list-row muted">No standard spring fits. Lower the target cycles or allow one or two springs.</div></div>
      <div v-else class="list">
        <div v-for="(o, i) in shown" :key="i" class="list-row" style="min-height:44px">
          <span class="grow">
            <strong>{{ o.count === 2 ? 'Pair' : 'Single' }} · {{ o.wire.toFixed(3) }} × {{ o.insideDiameter }} × {{ fmt(o.length) }}"</strong>
            <div class="sub spring-sub">{{ o.ippt }} IPPT each · {{ o.winds.join(' + ') }} wind · {{ o.matchPct > 0 ? '+' : '' }}{{ o.matchPct }}% of need</div>
          </span>
          <span class="cycles">{{ cyc(o.cycles) }}<div class="sub">est. cycles</div></span>
        </div>
      </div>
      <UButton v-if="sizing.options.length > 12" class="min-h-11" variant="ghost" color="neutral" style="margin-top:8px" @click="showAll = !showAll">{{ showAll ? 'Show fewer' : `Show all ${sizing.options.length}` }}</UButton>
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
.list-row .sub.spring-sub { white-space: normal; overflow: visible; text-overflow: clip; }
.cycles { text-align: right; font-weight: 600; }
</style>
