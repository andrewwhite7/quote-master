import { describe, expect, it } from 'vitest'
import { MIN_CYCLES, WIRE_SIZES, wireLabel, balancedWeight, cycleLife, formatFeet, isPositiveMeasure, pctOfNeed, designTurns, evaluateSpring, ippt, lengthForIppt, requiredIppt, sizeSprings, springsByWire } from '../../app/utils/spring'

describe('spring calculator', () => {
  it('uses Service Spring 7.88 turns for a 7ft door on the standard 4in drum (D400-144)', () => {
    expect(designTurns(84, 4)).toBeCloseTo(7.88, 2)
    expect(designTurns(96, 4)).toBeGreaterThan(designTurns(84, 4))
  })

  it('5.25in drum keeps the generic half-turn rounding', () => {
    expect(designTurns(84, 5.25)).toBe(Math.ceil((84 / (Math.PI * 5.25)) * 2) / 2 + 0.5)
  })

  it('IPPT falls as the spring gets longer and rises with wire size', () => {
    expect(ippt(0.234, 2, 30)).toBeLessThan(ippt(0.234, 2, 25))
    expect(ippt(0.243, 2, 25)).toBeGreaterThan(ippt(0.234, 2, 25))
  })

  it('lengthForIppt inverts ippt', () => {
    const len = lengthForIppt(0.25, 2.625, 20)
    expect(ippt(0.25, 2.625, len)).toBeCloseTo(20, 6)
  })

  it('required IPPT and balanced weight are inverses', () => {
    const need = requiredIppt(150, 4, 7.88)
    expect(balancedWeight(need, 4, 7.88)).toBeCloseTo(150, 6)
    // Service Spring D400-144: weight = total IPPT / 0.291033 at 7.88 turns.
    expect(balancedWeight(1, 4, 7.88)).toBeCloseTo(1 / 0.291033, 4)
    expect(requiredIppt(100, 5.25, 8)).toBeCloseTo((100 * 2.625) / 8, 6)
  })

  it('more stress means fewer cycles, and life is capped', () => {
    expect(cycleLife(0.234, 300_000)).toBeLessThan(cycleLife(0.234, 200_000))
    expect(cycleLife(0.234, 10_000)).toBe(100_000)
    expect(cycleLife(0.234, 100_000)).toBeLessThanOrEqual(100_000)
  })

  it('ranks residential IDs first by closest match, and widens only when none fit', () => {
    const r = sizeSprings({ weight: 150, height: 84, drumDiameter: 4 })
    expect(r.options.every((o) => o.insideDiameter <= 2)).toBe(true)
    const m = r.options.map((o) => Math.abs(o.matchPct))
    expect([...m].sort((a, b) => a - b)).toEqual(m)
    const heavy = sizeSprings({ weight: 260, height: 96, drumDiameter: 4 }, { counts: [2] })
    expect(heavy.options.length).toBeGreaterThan(0)
  })

  it('every sizing option actually balances the door within tolerance', () => {
    const door = { weight: 150, height: 84, drumDiameter: 4 }
    const r = sizeSprings(door)
    expect(r.options.length).toBeGreaterThan(0)
    for (const o of r.options) {
      expect(Math.abs(o.matchPct)).toBeLessThanOrEqual(3)
      expect(balancedWeight(o.ippt * o.count, 4, r.turns)).toBeGreaterThan(door.weight * 0.96)
      expect(balancedWeight(o.ippt * o.count, 4, r.turns)).toBeLessThan(door.weight * 1.04)
      expect(o.winds).toHaveLength(o.count)
    }
  })

  it('reports percent OF need, not percent error', () => {
    expect(pctOfNeed(0)).toBe(100)
    expect(pctOfNeed(-1.5)).toBe(98.5)
    expect(pctOfNeed(2.1)).toBe(102.1)
    const r = sizeSprings({ weight: 150, height: 84, drumDiameter: 4 })
    for (const o of r.options) expect(pctOfNeed(o.matchPct)).toBeCloseTo((o.ippt * o.count / r.requiredIppt) * 100, 0)
  })

  it('formats door heights in feet', () => {
    expect(formatFeet(84)).toBe("7'")
    expect(formatFeet(90)).toBe("7'6\"")
    expect(formatFeet(144)).toBe("12'")
  })

  it('lists distinct wire sizes small to large, starting near 10K cycles', () => {
    const r = sizeSprings({ weight: 150, height: 84, drumDiameter: 4 }, { counts: [2], insideDiameters: [2.25] })
    const { rows, belowFloor } = springsByWire(r.options)
    expect(belowFloor).toBe(false)
    expect(rows.length).toBeGreaterThan(1)
    for (const o of rows) expect(o.cycles).toBeGreaterThanOrEqual(MIN_CYCLES)
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.wire).toBeGreaterThan(rows[i - 1]!.wire)
    expect(rows[0]!.wire).toBeLessThan(rows.at(-1)!.wire)
    expect(rows[0]!.cycles).toBeLessThan(20_000)
    expect(rows.at(-1)!.cycles).toBeGreaterThanOrEqual(100_000)
  })

  it('never repeats a (count, wire, ID, length) row', () => {
    const r = sizeSprings({ weight: 150, height: 84, drumDiameter: 4 }, { insideDiameters: [2] })
    const { rows } = springsByWire(r.options)
    const keys = rows.map((o) => `${o.count}|${o.wire}|${o.insideDiameter}|${o.length}`)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('keeps the closest IPPT length per wire and falls back below the 10K floor', () => {
    const base = { count: 2 as const, wire: 0.234, insideDiameter: 2, ippt: 1, stress: 1, turns: 7.5, winds: ['left', 'right'] as ('left' | 'right')[] }
    const far = { ...base, length: 30, matchPct: 2, cycles: 20_000 }
    const near = { ...base, length: 29.5, matchPct: -0.5, cycles: 20_000 }
    expect(springsByWire([far, near]).rows).toEqual([near])
    const low = { ...base, length: 20, matchPct: 0, cycles: 4_000 }
    expect(springsByWire([low])).toEqual({ rows: [low], belowFloor: true })
    expect(springsByWire([])).toEqual({ rows: [], belowFloor: false })
  })

  it('a 7 ft door at 84 in is not mistaken for 7 in', () => {
    expect(designTurns(7, 4)).toBeLessThan(2)
    expect(designTurns(84, 4)).toBeGreaterThan(7)
  })

  it('respects the target cycle count and the one/two-spring choice', () => {
    const r = sizeSprings({ weight: 200, height: 96, drumDiameter: 4 }, { counts: [2], targetCycles: 100_000 })
    expect(r.options.every((o) => o.count === 2 && o.cycles >= 100_000)).toBe(true)
  })

  it('evaluating a measured spring reports IPPT and cycles', () => {
    const r = evaluateSpring({ wire: 0.2343, insideDiameter: 2, length: 30 }, 7.5)
    expect(r.ippt).toBeGreaterThan(0)
    // A short spring on a full wind is badly overstressed; a longer one lasts far longer.
    expect(evaluateSpring({ wire: 0.2343, insideDiameter: 2, length: 45 }, 7.5).cycles).toBeGreaterThan(r.cycles)
  })

  it('refuses non-positive door weight and spring length instead of computing negative IPPT', () => {
    expect(isPositiveMeasure(-50)).toBe(false)
    expect(isPositiveMeasure(0)).toBe(false)
    expect(isPositiveMeasure(150)).toBe(true)
    const sized = sizeSprings({ weight: -50, height: 84, drumDiameter: 4 })
    expect(sized.requiredIppt).toBe(0)
    expect(sized.options).toEqual([])
    expect(ippt(0.2343, 2, -5)).toBe(0)
    const measured = evaluateSpring({ wire: 0.2343, insideDiameter: 2, length: -5 }, 7.5)
    expect(measured.ippt).toBe(0)
    expect(measured.cycles).toBe(0)
    expect(balancedWeight(measured.ippt, 4, 7.5)).toBe(0)
  })

  it('wire sizes use exact gauges with clean labels', () => {
    for (const w of [0.2187, 0.2253, 0.2343, 0.2437, 0.2625]) expect(WIRE_SIZES).toContain(w)
    expect(wireLabel(0.207)).toBe('.207')
    expect(wireLabel(0.2187)).toBe('.2187')
    expect(wireLabel(0.25)).toBe('.250')
  })
})

// Service Spring (SSC Spring Engineering) app readings: 7' door, pair of 2,
// CANIMEX/TF D400-144 drum, 7.88 turns. [wire, ID, length, IPPT, cycles, pair lift lb] (#292)
const SERVICE_SPRING: [number, number, number, number, number, number][] = [
  [0.207, 2, 20, 26.71, 10_000, 183.5], [0.207, 2, 22, 24.16, 17_000, 166.0], [0.207, 2, 24, 22.05, 26_000, 151.6],
  [0.207, 2, 25, 21.13, 31_000, 145.2], [0.207, 2, 27.5, 19.14, 50_000, 131.5],
  [0.2187, 2, 23.5, 29.60, 13_000, 203.4], [0.2187, 2, 24, 28.95, 14_000, 199.0], [0.2187, 2, 25, 27.74, 18_000, 190.7],
  [0.2187, 2, 26, 26.63, 22_000, 183.0], [0.2187, 2, 28.5, 24.20, 34_000, 166.3], [0.2187, 2, 29, 23.77, 37_000, 163.3],
  [0.2187, 2, 31, 22.18, 52_000, 152.4], [0.2187, 2, 32, 21.46, 60_000, 147.5],
  [0.2253, 2, 24.5, 32.83, 12_000, 225.6], [0.2253, 2, 25, 32.14, 13_000, 220.9], [0.2253, 2, 26.5, 30.24, 18_000, 207.8],
  [0.2253, 2, 27.5, 29.09, 21_000, 199.9], [0.2253, 2, 30.5, 26.12, 35_000, 179.5], [0.2253, 2, 32, 24.85, 45_000, 170.8],
  [0.2437, 2, 34, 34.37, 27_000, 236.2],
  [0.295, 2.625, 34, 69.19, 12_000, 475.5], [0.295, 2.625, 34.5, 68.14, 13_000, 468.3],
]

describe('Service Spring calibration (#292)', () => {
  const turns = designTurns(84, 4)

  it('standard 4in drum on a 7ft door is 7.88 turns', () => {
    expect(Math.abs(turns - 7.88)).toBeLessThanOrEqual(0.05)
  })

  it.each(SERVICE_SPRING)('%s wire x %s ID x %s in', (wire, id, length, expIppt, expCycles, expLb) => {
    const r = evaluateSpring({ wire, insideDiameter: id, length }, turns)
    expect(Math.abs(r.ippt - expIppt)).toBeLessThanOrEqual(0.15)
    expect(Math.abs(balancedWeight(r.ippt * 2, 4, turns) - expLb)).toBeLessThanOrEqual(1.5)
    expect(Math.abs(r.cycles - expCycles)).toBeLessThanOrEqual(Math.max(expCycles * 0.1, 2000))
    expect(r.cycles % 1000).toBe(0)
  })

  it('.250 x 2 x 30 matches the Detroit Stock Springs chart and never reads under 1,000 cycles', () => {
    for (const t of [7.5, 7.88]) {
      const r = evaluateSpring({ wire: 0.25, insideDiameter: 2, length: 30 }, t)
      expect(Math.abs(r.ippt - 44.4)).toBeLessThanOrEqual(0.15)
      expect(r.cycles).toBeGreaterThanOrEqual(10_000)
    }
  })
})
