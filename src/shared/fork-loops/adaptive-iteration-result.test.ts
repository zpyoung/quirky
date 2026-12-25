import { expect, it } from 'vitest'
import type { AdaptiveIterationDetail } from './adaptive-iteration-detail'
import { adaptiveIterationResult } from './adaptive-iteration-result'
import { completeObjective, improveObjective, makeExplanation } from './adaptive-loop.test-fixture'
import { OBJECTIVE_METRIC_ID } from './adaptive-objective'
import type { ObjectiveExplanation, ObservationValue } from './adaptive-observation'

function detail(
  explanation: Partial<ObjectiveExplanation> | null,
  value?: ObservationValue
): AdaptiveIterationDetail {
  return {
    observations: value
      ? [
          {
            seq: 1,
            at: 1,
            signalId: OBJECTIVE_METRIC_ID,
            objectiveRevision: 1,
            reliability: 'deterministic',
            value
          }
        ]
      : [],
    decision: explanation && { at: 1, explanation: makeExplanation(explanation) }
  }
}

const unmet = (status: 'failed' | 'unavailable'): ObjectiveExplanation['unmet'] => [
  { kind: 'signal', id: 'check-1', status }
]

it.each([
  ['the host accepted it', detail({ outcome: 'succeeded' }), 'met'],
  ['a check failed', detail({ unmet: unmet('failed') }), 'not-yet'],
  ['the check could not run', detail({ unmet: unmet('unavailable') }), 'unknown'],
  ['nothing says why', detail({}), 'unknown'],
  ['nothing was decided', detail(null), 'unknown'],
  ['the host sent no detail', undefined, 'unknown']
])('reads a finished goal only from the host: %s', (_name, input, kind) => {
  expect(adaptiveIterationResult(completeObjective, input)).toEqual({ kind })
})

it('shows a reading as it was measured and a missing one as unknown', () => {
  const reading = { kind: 'reading', value: 140, unit: 'ms' } as const
  expect(adaptiveIterationResult(improveObjective, detail({}, reading))).toEqual(reading)
  expect(
    adaptiveIterationResult(improveObjective, detail({}, { kind: 'unknown', reason: 'exit 1' }))
  ).toEqual({ kind: 'unknown' })
})
