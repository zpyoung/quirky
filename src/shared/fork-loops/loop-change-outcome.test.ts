import { expect, it } from 'vitest'
import type { LoopAttempt } from './loop-attempt'
import { loopChangeOutcome } from './loop-change-outcome'

const attempts = (...dispositions: LoopAttempt['disposition'][]) =>
  dispositions.map((disposition) => ({ disposition, closedFinding: false }))

it('credits a change only with a gain that was measured', () => {
  expect(loopChangeOutcome(attempts('unchanged', 'advanced', 'regressed'))).toBe('improved')
  expect(loopChangeOutcome([{ disposition: 'unchanged', closedFinding: true }])).toBe('improved')
  expect(loopChangeOutcome(attempts('unchanged', 'regressed', 'unchanged'))).toBe('no-improvement')
  expect(loopChangeOutcome(attempts('unchanged', 'unchanged'))).toBe('none-yet')
  expect(loopChangeOutcome([])).toBe('none-yet')
  expect(loopChangeOutcome(attempts('unverified', 'crashed'))).toBe('not-measured')
})
