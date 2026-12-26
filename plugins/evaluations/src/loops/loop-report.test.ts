import { expect, it } from 'vitest'
import { describeLoop } from './loop-report'
import { judgedLoop } from './loop-scenario.fixture'

it('counts answers without a known time as unknown, never as no wait', () => {
  // the fixture loop was asked twice and only one answer has a known time
  const detail = describeLoop(judgedLoop('a'), { hasRule: true })
  expect(detail.answers).toEqual({ median: 60_000, count: 1, unknown: 1, totalMs: null })
})

it('totals the time people took only when every answer time is known', () => {
  const detail = describeLoop(
    judgedLoop('a', {}, (before) => ({ ...before, answerWaitsMs: [1_000, 3_000] })),
    { hasRule: true }
  )
  expect(detail.answers).toEqual({ median: 2_000, count: 2, unknown: 0, totalMs: 4_000 })
})

it('attributes a loop to its other workers, critic and races', () => {
  const detail = describeLoop(
    judgedLoop('a', {}, (before) => ({
      ...before,
      roles: { ...before.roles, otherWorkers: true },
      races: { total: 2, applied: 1, workersStarted: 3 }
    })),
    { hasRule: true }
  )
  expect(detail).toMatchObject({ otherWorkers: true, races: 2 })
})
