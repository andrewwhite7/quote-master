import { describe, expect, it } from 'vitest'
import { MIN_CYCLES, balancedWeight, cycleLife, formatFeet, pctOfNeed, designTurns, evaluateSpring, ippt, lengthForIppt, requiredIppt, sizeSprings, springsByWire } from '../../app/utils/spring'

describe('spring calculator', () => {
  it('uses the familiar 7.5 / 8.5 turns for 7ft / 8ft doors on a 4in drum', () => {
    expect(designTurns(84, 4)).toBe(7.5)
    expect(designTurns(96, 4)).toBe(8.5)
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
    const need = requiredIppt(150, 4, 7.5)
    expect(need).toBeCloseTo(40, 6)
    expect(balancedWeight(need, 4, 7.5)).toBeCloseTo(150, 6)
  })

  it('more stress means fewer cycles, and life is capped', () => {
    expect(cycleLife(0.234, 150_000)).toBeLessThan(cycleLife(0.234, 120_000))
    expect(cycleLife(0.234, 10_000)).toBe(100_000)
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
    // 2.25" ID: with the current (uncalibrated) cycle model, a 2" ID pair only has one wire above 10K.
    const r = sizeSprings({ weight: 150, height: 84, drumDiameter: 4 }, { counts: [2], insideDiameters: [2.25] })
    const { rows, belowFloor } = springsByWire(r.options)
    expect(belowFloor).toBe(false)
    expect(rows.length).toBeGreaterThan(1)
    for (const o of rows) expect(o.cycles).toBeGreaterThanOrEqual(MIN_CYCLES)
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.wire).toBeGreaterThan(rows[i - 1]!.wire)
    expect(rows[0]!.wire).toBeLessThan(rows.at(-1)!.wire)
    expect(rows[0]!.wire).toBe(0.234)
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
    expect(designTurns(7, 4)).toBe(1.5)
    expect(designTurns(84, 4)).toBe(7.5)
  })

  it('respects the target cycle count and the one/two-spring choice', () => {
    const r = sizeSprings({ weight: 200, height: 96, drumDiameter: 4 }, { counts: [2], targetCycles: 100_000 })
    expect(r.options.every((o) => o.count === 2 && o.cycles >= 100_000)).toBe(true)
  })

  it('evaluating a measured spring reports IPPT and cycles', () => {
    const r = evaluateSpring({ wire: 0.234, insideDiameter: 2, length: 30 }, 7.5)
    expect(r.ippt).toBeGreaterThan(0)
    // A short spring on a full wind is badly overstressed; a longer one lasts far longer.
    expect(evaluateSpring({ wire: 0.234, insideDiameter: 2, length: 45 }, 7.5).cycles).toBeGreaterThan(r.cycles)
  })
})
