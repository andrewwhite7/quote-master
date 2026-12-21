/* Port of app/utils/spring.ts — same constants and formulas as the CRM. */
(function (root) {
  const RATE_K = 2969795
  const DEAD_COILS = 3.9
  const SPRING_CALIBRATION = { a: 6.4703, b: -1.304762e-5, m: 0.2, maxCycles: 100000 }
  const WIRE_SIZES = [0.177, 0.192, 0.207, 0.2187, 0.2253, 0.2343, 0.2437, 0.250, 0.2625, 0.273, 0.283, 0.295, 0.306]
  const INSIDE_DIAMETERS = [1.75, 2, 2.25, 2.625, 3.75]
  const RESIDENTIAL_IDS = [1.75, 2]
  const DRUM_PRESETS = [
    { label: 'Standard 4"', diameter: 4, code: 'D400-144', turnAllowance: 1.195, arm: 7.88 * 0.291033 },
    { label: '5.25"', diameter: 5.25 },
  ]
  const DOOR_HEIGHTS = [84, 90, 96, 108, 120, 144]
  const MIN_LENGTH = 12
  const MAX_LENGTH = 60
  const MAX_OFF_PCT = 3
  const MIN_CYCLES = 10000

  const round = (n, places) => {
    const f = 10 ** places
    return Math.round(n * f) / f
  }
  const presetFor = (drumDiameter) => DRUM_PRESETS.find((p) => p.diameter === drumDiameter)

  function wireLabel(wire) {
    const t = wire.toFixed(4)
    return (t.endsWith('0') ? t.slice(0, -1) : t).replace(/^0/, '')
  }
  function drumArm(drumDiameter) {
    return presetFor(drumDiameter)?.arm ?? drumDiameter / 2
  }
  function designTurns(heightIn, drumDiameter) {
    const travel = heightIn / (Math.PI * drumDiameter)
    const allowance = presetFor(drumDiameter)?.turnAllowance
    if (allowance !== undefined) return round(travel + allowance, 2)
    return Math.ceil(travel * 2) / 2 + 0.5
  }
  function ippt(wire, insideDiameter, length) {
    const meanDiameter = insideDiameter + wire
    const coils = length / wire - DEAD_COILS
    return (RATE_K * wire ** 4) / (meanDiameter * coils)
  }
  function lengthForIppt(wire, insideDiameter, target) {
    return wire * (DEAD_COILS + (RATE_K * wire ** 4) / ((insideDiameter + wire) * target))
  }
  function requiredIppt(weight, drumDiameter, turns) {
    return (weight * drumArm(drumDiameter)) / turns
  }
  function balancedWeight(totalIppt, drumDiameter, turns) {
    return (totalIppt * turns) / drumArm(drumDiameter)
  }
  function peakStress(wire, insideDiameter, ipptEach, turns) {
    const c = (insideDiameter + wire) / wire
    const kb = (4 * c * c - c - 1) / (4 * c * (c - 1))
    const torque = ipptEach * turns
    return (kb * 32 * torque) / (Math.PI * wire ** 3)
  }
  function cycleLife(wire, stress) {
    const k = SPRING_CALIBRATION
    const cycles = 10 ** (k.a + k.b * stress * wire ** k.m)
    return Math.max(0, Math.min(k.maxCycles, Math.round(cycles / 1000) * 1000))
  }
  function evaluateSpring(spec, turns) {
    const i = ippt(spec.wire, spec.insideDiameter, spec.length)
    const s = peakStress(spec.wire, spec.insideDiameter, i, turns)
    return { ...spec, ippt: round(i, 2), stress: Math.round(s), cycles: cycleLife(spec.wire, s) }
  }
  function sizeSprings(door, opts = {}) {
    const turns = designTurns(door.height, door.drumDiameter)
    const need = requiredIppt(door.weight, door.drumDiameter, turns)
    const build = (ids) => {
      const options = []
      for (const count of opts.counts ?? [2, 1]) {
        const each = need / count
        for (const id of ids) {
          for (const wire of opts.wires ?? WIRE_SIZES) {
            const length = Math.round(lengthForIppt(wire, id, each) * 4) / 4
            if (length < MIN_LENGTH || length > MAX_LENGTH) continue
            const r = evaluateSpring({ wire, insideDiameter: id, length }, turns)
            const matchPct = round(((r.ippt * count) / need - 1) * 100, 1)
            if (Math.abs(matchPct) > MAX_OFF_PCT) continue
            if (opts.targetCycles && r.cycles < opts.targetCycles) continue
            options.push({
              count, wire, insideDiameter: id, length, ippt: r.ippt, matchPct,
              stress: r.stress, cycles: r.cycles, turns,
              winds: count === 2 ? ['left', 'right'] : ['right'],
            })
          }
        }
      }
      return options.sort((a, b) => Math.abs(a.matchPct) - Math.abs(b.matchPct) || b.cycles - a.cycles || a.count - b.count)
    }
    let options = build(opts.insideDiameters ?? RESIDENTIAL_IDS)
    if (!opts.insideDiameters && !options.length) options = build(INSIDE_DIAMETERS)
    return { turns, requiredIppt: round(need, 2), options }
  }
  function pctOfNeed(matchPct) {
    return round(100 + matchPct, 1)
  }
  function springsByWire(options, minCycles = MIN_CYCLES) {
    const closest = (a, b) => Math.abs(a.matchPct) - Math.abs(b.matchPct) || b.cycles - a.cycles
    const best = new Map()
    for (const o of options) {
      if (o.cycles < minCycles) continue
      const key = `${o.count}|${o.insideDiameter}|${o.wire}`
      const cur = best.get(key)
      if (!cur || closest(o, cur) < 0) best.set(key, o)
    }
    const rows = [...best.values()].sort((a, b) => a.wire - b.wire || a.length - b.length || Math.abs(a.matchPct) - Math.abs(b.matchPct) || a.count - b.count || a.insideDiameter - b.insideDiameter)
    if (rows.length || !options.length) return { rows, belowFloor: false }
    const fallback = [...options].sort((a, b) => b.cycles - a.cycles || Math.abs(a.matchPct) - Math.abs(b.matchPct))[0]
    return { rows: [fallback], belowFloor: true }
  }
  function formatFeet(inches) {
    const ft = Math.floor(inches / 12)
    const rest = round(inches - ft * 12, 2)
    return rest ? `${ft}'${rest}"` : `${ft}'`
  }
  function cycleLabel(n) {
    if (n < 1000) return 'Under 1,000'
    if (n >= SPRING_CALIBRATION.maxCycles) return `${SPRING_CALIBRATION.maxCycles.toLocaleString()}+`
    return n.toLocaleString()
  }

  root.SquatchSpring = {
    RATE_K, DEAD_COILS, SPRING_CALIBRATION, WIRE_SIZES, INSIDE_DIAMETERS, RESIDENTIAL_IDS,
    DRUM_PRESETS, DOOR_HEIGHTS, MIN_CYCLES, wireLabel, drumArm, designTurns, ippt, lengthForIppt,
    requiredIppt, balancedWeight, peakStress, cycleLife, evaluateSpring, sizeSprings, pctOfNeed,
    springsByWire, formatFeet, cycleLabel,
  }
})(typeof window !== 'undefined' ? window : globalThis)
