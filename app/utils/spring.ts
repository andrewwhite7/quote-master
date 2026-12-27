// Torsion-spring calculator for residential sectional garage doors (#222).
//
// Tech-only and internal. Formulas are the standard textbook torsion-spring
// relations, re-derived here (no third-party data or code). The numbers a tech
// sees must be checked against the Service Spring app before this ships:
// see SPRING_CALIBRATION below. A wrong spring is a safety issue.

/**
 * Torsion-spring rate constant, K = E / (64 / 2pi) in psi, so that
 * IPPT = K * wire^4 / (meanDiameter * activeCoils). Fitted to Service Spring
 * (SSC Spring Engineering) app readings; see tests/unit/spring.test.ts.
 */
export const RATE_K = 2_969_795
/** Dead coils (the two cones) that do not count toward the spring rate. */
export const DEAD_COILS = 3.9

/**
 * Cycle-life model: the S-N bending-stress relation
 * log10(cycles) = a + b * peakStress * wire^m, with the ASTM A229 exponent m.
 * Pure formula (no lookup table). Cold-coiled oil-tempered wire runs above
 * nominal bending stress in the wind direction; the fitted `a` and `b` absorb
 * that. These are the ONLY tuning knobs.
 */
export const SPRING_CALIBRATION = {
  a: 6.4703,
  b: -1.304762e-5,
  m: 0.2,
  /** Displayed cap. Estimates above this are not trusted. */
  maxCycles: 100_000,
} as const

/** Exact ASTM / Service Spring wire gauges (d^4 amplifies rounding). Use `wireLabel` to display. */
export const WIRE_SIZES = [0.177, 0.192, 0.207, 0.2187, 0.2253, 0.2343, 0.2437, 0.250, 0.2625, 0.273, 0.283, 0.295, 0.306] as const

/** Clean wire label: `.207`, `.2187`, `.250`. */
export function wireLabel(wire: number): string {
  const t = wire.toFixed(4)
  return (t.endsWith('0') ? t.slice(0, -1) : t).replace(/^0/, '')
}
export const INSIDE_DIAMETERS = [1.75, 2, 2.25, 2.625, 3.75] as const
/** Common residential IDs. Larger IDs are only offered on request or when nothing else fits. */
export const RESIDENTIAL_IDS = [1.75, 2] as const

export interface DrumPreset {
  label: string
  diameter: number
  /**
   * Fitted drum math. `turnAllowance` is the turns added to travel turns
   * (height / (pi * diameter)); `arm` is the effective moment arm in inches
   * (cable build-up makes it larger than the nominal radius). When absent,
   * turns are travel rounded up to a half plus a half-turn pre-tension, and
   * the arm is the nominal radius.
   */
  code?: string
  turnAllowance?: number
  arm?: number
}

/**
 * Drum diameters in inches. The UI only offers these presets (no free entry yet).
 * Standard 4" (CANIMEX/TF D400-144) is fitted to Service Spring: 7.88 turns on
 * a 7' door, and weight = total IPPT / 0.291033 at those turns. Other heights
 * are extrapolated with the same constants. 5.25" has no Service Spring data
 * yet and keeps the generic math.
 */
export const DRUM_PRESETS: readonly DrumPreset[] = [
  { label: 'Standard 4"', diameter: 4, code: 'D400-144', turnAllowance: 1.195, arm: 7.88 * 0.291033 },
  { label: '5.25"', diameter: 5.25 },
]

const presetFor = (drumDiameter: number) => DRUM_PRESETS.find((p) => p.diameter === drumDiameter)

/** Effective moment arm (in) of a drum. */
export function drumArm(drumDiameter: number): number {
  return presetFor(drumDiameter)?.arm ?? drumDiameter / 2
}

export type Wind = 'left' | 'right'

const round = (n: number, places: number) => { const f = 10 ** places; return Math.round(n * f) / f }

/** Turns to wind: fitted preset math, else travel turns rounded up to a half plus a half-turn of pre-tension. */
export function designTurns(heightIn: number, drumDiameter: number): number {
  const travel = heightIn / (Math.PI * drumDiameter)
  const allowance = presetFor(drumDiameter)?.turnAllowance
  if (allowance !== undefined) return round(travel + allowance, 2)
  return Math.ceil(travel * 2) / 2 + 0.5
}

/** True when `n` is a finite number greater than 0. */
export function isPositiveMeasure(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0
}

/** Inch-pounds of torque per turn of one spring. */
export function ippt(wire: number, insideDiameter: number, length: number): number {
  if (!isPositiveMeasure(wire) || !isPositiveMeasure(insideDiameter) || !isPositiveMeasure(length)) return 0
  const meanDiameter = insideDiameter + wire
  const coils = length / wire - DEAD_COILS
  if (!(coils > 0)) return 0
  return (RATE_K * wire ** 4) / (meanDiameter * coils)
}

/** Length (in) of a spring that delivers `target` IPPT. */
export function lengthForIppt(wire: number, insideDiameter: number, target: number): number {
  return wire * (DEAD_COILS + (RATE_K * wire ** 4) / ((insideDiameter + wire) * target))
}

/** Total IPPT (all springs together) that balances the door. */
export function requiredIppt(weight: number, drumDiameter: number, turns: number): number {
  return (weight * drumArm(drumDiameter)) / turns
}

/** Door weight (lb) that springs with total IPPT balance. */
export function balancedWeight(totalIppt: number, drumDiameter: number, turns: number): number {
  return (totalIppt * turns) / drumArm(drumDiameter)
}

/** Peak bending stress (psi) in one spring wound `turns` turns. */
export function peakStress(wire: number, insideDiameter: number, ipptEach: number, turns: number): number {
  const c = (insideDiameter + wire) / wire
  const kb = (4 * c * c - c - 1) / (4 * c * (c - 1))
  const torque = ipptEach * turns
  return (kb * 32 * torque) / (Math.PI * wire ** 3)
}

/** Estimated cycles from peak bending stress (psi), rounded to the nearest 1,000 and capped. */
export function cycleLife(wire: number, stress: number): number {
  const k = SPRING_CALIBRATION
  const cycles = 10 ** (k.a + k.b * stress * wire ** k.m)
  return Math.max(0, Math.min(k.maxCycles, Math.round(cycles / 1000) * 1000))
}

export interface SpringSpec { wire: number, insideDiameter: number, length: number }
export interface SpringResult extends SpringSpec { ippt: number, stress: number, cycles: number }

export function evaluateSpring(spec: SpringSpec, turns: number): SpringResult {
  if (!isPositiveMeasure(spec.wire) || !isPositiveMeasure(spec.insideDiameter) || !isPositiveMeasure(spec.length) || !isPositiveMeasure(turns)) {
    return { ...spec, ippt: 0, stress: 0, cycles: 0 }
  }
  const i = ippt(spec.wire, spec.insideDiameter, spec.length)
  const s = peakStress(spec.wire, spec.insideDiameter, i, turns)
  return { ...spec, ippt: round(i, 2), stress: Math.round(s), cycles: cycleLife(spec.wire, s) }
}

export interface DoorInput { weight: number, height: number, drumDiameter: number }

export interface SizingOption {
  count: 1 | 2
  wire: number
  insideDiameter: number
  /** Length after rounding to the nearest quarter inch. */
  length: number
  ippt: number
  /** Total IPPT of the set vs. what the door needs, in percent. */
  matchPct: number
  stress: number
  cycles: number
  turns: number
  /** Two springs are one left and one right wind. */
  winds: Wind[]
}

export interface SizingResult {
  turns: number
  requiredIppt: number
  options: SizingOption[]
}

const MIN_LENGTH = 12
const MAX_LENGTH = 60
const MAX_OFF_PCT = 3

export function sizeSprings(door: DoorInput, opts: { counts?: (1 | 2)[], targetCycles?: number, insideDiameters?: readonly number[], wires?: readonly number[] } = {}): SizingResult {
  if (!isPositiveMeasure(door.weight) || !isPositiveMeasure(door.height) || !isPositiveMeasure(door.drumDiameter)) {
    return { turns: 0, requiredIppt: 0, options: [] }
  }
  const turns = designTurns(door.height, door.drumDiameter)
  const need = requiredIppt(door.weight, door.drumDiameter, turns)
  const build = (ids: readonly number[]) => {
    const options: SizingOption[] = []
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
          options.push({ count, wire, insideDiameter: id, length, ippt: r.ippt, matchPct, stress: r.stress, cycles: r.cycles, turns, winds: count === 2 ? ['left', 'right'] : ['right'] })
        }
      }
    }
    // Closest IPPT match first, then more cycles, then fewer springs.
    return options.sort((a, b) => Math.abs(a.matchPct) - Math.abs(b.matchPct) || b.cycles - a.cycles || a.count - b.count)
  }
  // Explicit IDs are used as given. By default try residential IDs, and only widen if none fit.
  let options = build(opts.insideDiameters ?? RESIDENTIAL_IDS)
  if (!opts.insideDiameters && !options.length) options = build(INSIDE_DIAMETERS)
  return { turns, requiredIppt: round(need, 2), options }
}

/** Fewest estimated cycles a spring may have to be listed. */
export const MIN_CYCLES = 10_000

/** Door heights offered in the UI, in inches (7', 7'6", 8', 9', 10', 12'). */
export const DOOR_HEIGHTS = [84, 90, 96, 108, 120, 144] as const

/** Feet-and-inches label for a height in inches, e.g. 90 -> `7'6"`. */
export function formatFeet(inches: number): string {
  const ft = Math.floor(inches / 12)
  const rest = round(inches - ft * 12, 2)
  return rest ? `${ft}'${rest}"` : `${ft}'`
}

/** Total IPPT of a set as a percent of what the door needs, e.g. 100 for a perfect match. */
export function pctOfNeed(matchPct: number): number {
  return round(100 + matchPct, 1)
}

export interface WireList {
  rows: SizingOption[]
  /** True when nothing reaches the floor and `rows` holds the best available instead. */
  belowFloor: boolean
}

/**
 * One row per distinct (count, ID, wire): the closest IPPT length, then the
 * most cycles. Rows reach `minCycles` and run smallest wire to largest, then
 * shortest length, then closest match. If nothing reaches the floor, returns
 * the single longest-lived option and sets `belowFloor`.
 */
export function springsByWire(options: SizingOption[], minCycles: number = MIN_CYCLES): WireList {
  const closest = (a: SizingOption, b: SizingOption) => Math.abs(a.matchPct) - Math.abs(b.matchPct) || b.cycles - a.cycles
  const best = new Map<string, SizingOption>()
  for (const o of options) {
    if (o.cycles < minCycles) continue
    const key = `${o.count}|${o.insideDiameter}|${o.wire}`
    const cur = best.get(key)
    if (!cur || closest(o, cur) < 0) best.set(key, o)
  }
  const rows = [...best.values()].sort((a, b) => a.wire - b.wire || a.length - b.length || Math.abs(a.matchPct) - Math.abs(b.matchPct) || a.count - b.count || a.insideDiameter - b.insideDiameter)
  if (rows.length || !options.length) return { rows, belowFloor: false }
  const fallback = [...options].sort((a, b) => b.cycles - a.cycles || Math.abs(a.matchPct) - Math.abs(b.matchPct))[0]!
  return { rows: [fallback], belowFloor: true }
}
