import { expect, it } from 'vitest'
import { makeAdaptiveLoop, rubricExplanation, rubricObjective } from './adaptive-loop.test-fixture'
import { pauseDetailText } from './pause-detail-text'

it('says what a person has to do when the pause was cut in the middle of its code', () => {
  const explanation = rubricExplanation(
    'unavailable',
    'person_needed:evidence_missing:text:too_large'
  )
  const loop = makeAdaptiveLoop(rubricObjective, explanation, {
    state: 'paused',
    pauseReason: 'measurement-unavailable',
    pauseDetail: explanation.detail.slice(0, explanation.detail.indexOf('_large'))
  })
  expect(pauseDetailText(loop)).toMatch(/^A file: .*too large.*resume\.$/)
})
