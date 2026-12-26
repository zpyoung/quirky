import { expect, it } from 'vitest'
import {
  makeExplanation,
  rubricExplanation,
  rubricObjective
} from '../../shared/fork-loops/adaptive-loop.test-fixture'
import { describeUnmet } from '../../shared/fork-loops/adaptive-observation'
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

it.each([
  [
    'person_needed:evidence_missing:screenshot:not_a_picture',
    "A screenshot isn't a PNG, JPEG or WebP picture. Replace it, then resume."
  ],
  ['mandatory_unknown:criterion-1', expect.stringMatching(/; Greeting: couldn't be measured$/)]
])('reads the last reason whole in a detail too long to show: %s', (detail, text) => {
  const unmet = ['requirement-1', 'requirement-2', 'rubric-1'].map((id) => ({
    kind: 'signal' as const,
    id,
    status: 'unavailable' as const,
    detail
  }))
  const explanation = makeExplanation({
    detail: `0 of 1 required signals pass; missing ${describeUnmet(unmet)}`,
    unmet
  })
  const h = createHarness({
    config: { adaptive: { version: 1, evidenceScope: 'loop', objective: rubricObjective } },
    loop: {
      state: 'paused',
      pauseReason: 'measurement-unavailable',
      pauseDetail: explanation.detail
    }
  })
  const notice = pauseNotice(h.row(), 'measurement-unavailable', { at: 1, explanation })

  expect(explanation.detail.length).toBeGreaterThan(200)
  expect(notice?.detail).toEqual(text)
})

it('leaves the notification of a Standard loop as it is', () => {
  expect(noticeOf('cap-cost', null, false)).toBe('cap-cost')
  expect(noticeOf('no-progress', 'same_error', false)).toBe('no-progress: same_error')
})
