import { expect, it } from 'vitest'
import {
  rubricExplanation,
  rubricObjective
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import type { PauseReason } from '../../shared/fork-loops/loop-types'
import { createHarness } from './loop-driver.test-support'
import { pauseNotice } from './loop-pause-notice'

function noticeOf(
  pauseReason: PauseReason,
  pauseDetail: string | null,
  isAdaptive = true
): string | undefined {
  const adaptive = {
    version: 1 as const,
    evidenceScope: 'loop' as const,
    objective: rubricObjective
  }
  const h = createHarness({
    config: isAdaptive ? { adaptive } : {},
    loop: { state: 'paused', pauseReason, pauseDetail }
  })
  return pauseNotice(h.row(), pauseReason)?.detail
}

it.each<[PauseReason, string | null, string]>([
  ['cap-cost', null, 'Cost cap reached'],
  ['no-progress', null, 'No progress'],
  ['crashed', 'round-invalid', 'Agent kept crashing: round invalid'],
  [
    'measurement-unavailable',
    rubricExplanation('unavailable', 'incumbent_not_verified').detail,
    "Goal could not be measured: 0 of 1 required signals pass; missing Greeting: couldn't be measured (The earlier version couldn't be judged against the rubric.)"
  ],
  ['protected-path', 'my_notes, secrets.pem', 'Touched a protected path: my_notes, secrets.pem']
])('says why a loop with a goal paused, in words: %s', (reason, detail, text) => {
  expect(noticeOf(reason, detail)).toBe(text)
})

it('leaves the notification of a Standard loop as it is', () => {
  expect(noticeOf('cap-cost', null, false)).toBe('cap-cost')
  expect(noticeOf('no-progress', 'same_error', false)).toBe('no-progress: same_error')
})
