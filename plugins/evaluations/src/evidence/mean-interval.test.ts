import { describe, expect, it } from 'vitest'
import {
  bettingMeanInterval,
  boundedDeltaInterval,
  boundedMeanInterval,
  descriptiveMeanInterval,
  smallestShownSaving,
  unitsToRuleOutLoss
} from './mean-interval'
import type { UnitRange } from './unit-range'

const exact = (...values: number[]): UnitRange[] =>
  values.map((value) => ({ low: value, high: value }))
const repeat = (count: number, value: number): UnitRange[] =>
  exact(...Array.from({ length: count }, () => value))
const missing: UnitRange = { low: null, high: null }
const share = { min: 0, max: 1 }

function binomial(trials: number, hits: number, chance: number): number {
  let ways = 1
  for (let index = 1; index <= hits; index += 1) {
    ways = (ways * (trials - hits + index)) / index
  }
  return ways * chance ** hits * (1 - chance) ** (trials - hits)
}

describe('bounded intervals', () => {
  it('misses the true rate no more often than allowed at any rate', () => {
    const units = 12
    const intervals = Array.from({ length: units + 1 }, (_, hits) =>
      boundedMeanInterval([...repeat(hits, 1), ...repeat(units - hits, 0)], share, 0.05)
    )
    for (let rate = 0.02; rate < 1; rate += 0.02) {
      const chanceOf = (isMiss: (low: number, high: number) => boolean): number =>
        intervals.reduce(
          (sum, { low, high }, hits) =>
            isMiss(low ?? 0, high ?? 1) ? sum + binomial(units, hits, rate) : sum,
          0
        )
      expect(chanceOf((low) => rate < low)).toBeLessThanOrEqual(0.05)
      expect(chanceOf((_, high) => rate > high)).toBeLessThanOrEqual(0.05)
    }
  })

  it('does not call a short run of ties or wins conclusive', () => {
    const ties = boundedDeltaInterval(repeat(20, 0), 1, 0.025)
    expect(ties.low).toBeCloseTo(-0.1967, 3)
    expect(ties.high).toBeCloseTo(0.1967, 3)
    expect(boundedDeltaInterval(repeat(6, 1), 1, 0.025).low).toBeLessThan(0)
    expect(boundedDeltaInterval(repeat(10, 1), 1, 0.025).low).toBeGreaterThan(0)
  })

  it('counts a missing unit as the worst value for either side', () => {
    const complete = boundedDeltaInterval(repeat(30, 1), 1, 0.025)
    const partial = boundedDeltaInterval([...repeat(30, 1), missing, missing], 1, 0.025)
    const imputed = boundedDeltaInterval([...repeat(30, 1), ...repeat(2, -1)], 1, 0.025)
    expect(partial.low).toBeLessThan(complete.low ?? 0)
    expect(partial.low).toBe(imputed.low)
    expect(partial).toMatchObject({ estimate: 1, units: 32, exactUnits: 30 })
    expect(boundedDeltaInterval([missing], 1, 0.025)).toMatchObject({ estimate: null, low: -1 })
  })

  it('gives the number of clean units a tolerance needs', () => {
    const units = unitsToRuleOutLoss(0.05, 1, 0.025)
    expect(units).toBe(86)
    expect(boundedDeltaInterval(repeat(units, 0), 1, 0.025).low).toBeGreaterThanOrEqual(-0.05)
    expect(boundedDeltaInterval(repeat(units - 1, 0), 1, 0.025).low).toBeLessThan(-0.05)
  })
})

describe('amounts under a cap', () => {
  const cap = { min: 0, max: 1_000 }

  it('misses the true mean no more often than allowed, however rare the extreme value', () => {
    const units = 20
    const tail = 0.025
    const intervals = Array.from({ length: units + 1 }, (_, extremes) =>
      bettingMeanInterval([...repeat(extremes, 1_000), ...repeat(units - extremes, 10)], cap, tail)
    )
    for (const rate of [0.005, 0.01, 0.05, 0.1, 0.2, 0.35, 0.5, 0.8, 0.95, 0.99]) {
      const truth = 1_000 * rate + 10 * (1 - rate)
      const chanceOf = (isMiss: (low: number, high: number) => boolean): number =>
        intervals.reduce(
          (sum, { low, high }, extremes) =>
            isMiss(low ?? 0, high ?? 1_000) ? sum + binomial(units, extremes, rate) : sum,
          0
        )
      expect(chanceOf((low) => truth < low)).toBeLessThanOrEqual(tail)
      expect(chanceOf((_, high) => truth > high)).toBeLessThanOrEqual(tail)
    }
  })

  it('supports nothing at an end without a bound, or once a value breaks one', () => {
    const steady = repeat(100, 10)
    expect(bettingMeanInterval(steady, { min: 0, max: null }, 0.025)).toMatchObject({
      estimate: 10,
      low: expect.any(Number),
      high: null
    })
    expect(bettingMeanInterval([...steady, ...exact(1_001)], cap, 0.025)).toMatchObject({
      low: null,
      high: null
    })
    expect(bettingMeanInterval([...steady, { low: 10, high: null }], cap, 0.025)).toMatchObject({
      low: expect.any(Number),
      high: null
    })
  })

  it('gives the saving a sample can show', () => {
    const changes = { min: -1_000, max: 1_000 }
    const saving = smallestShownSaving(100, 1_000, 20, 0.025) ?? 0
    expect(saving).toBeCloseTo(65.7, 1)
    const highFor = (saved: number) =>
      bettingMeanInterval(repeat(100, -saved), changes, 0.025).high ?? 0
    expect(highFor(saving)).toBeLessThan(-20)
    expect(highFor(saving * 0.9)).toBeGreaterThan(-20)
    expect(smallestShownSaving(6, 1_000, 0, 0.025)).toBeNull()
  })
})

describe('descriptive intervals', () => {
  it('matches the published t interval for odd and even degrees of freedom', () => {
    const nine = descriptiveMeanInterval(exact(1, 2, 3, 4, 5, 6, 7, 8, 9), 0.025)
    expect(nine.high).toBeCloseTo(5 + (2.306004 * Math.sqrt(7.5)) / 3, 5)
    const ten = descriptiveMeanInterval(exact(1, 2, 3, 4, 5, 6, 7, 8, 9, 10), 0.025)
    expect(ten.low).toBeCloseTo(5.5 - 2.262157 * Math.sqrt(9.1666667 / 10), 5)
  })

  it('leaves an end open when a cost is only known to be at least something', () => {
    const partial = descriptiveMeanInterval(
      [...exact(1, 2, 3, 2, 1, 2, 3), { low: 2, high: null }],
      0.025
    )
    expect(partial.high).toBeNull()
    expect(partial.low).not.toBeNull()
    expect(descriptiveMeanInterval(exact(-5, -5, -5), 0.025)).toMatchObject({
      low: null,
      high: null
    })
  })
})
