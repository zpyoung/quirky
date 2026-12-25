import { expect, it } from 'vitest'
import { groupOutcomes } from './adaptive-assessment'
import type { EvidenceGroup } from './adaptive-evidence-groups'
import { improveObjective } from './adaptive-loop.test-fixture'
import { OBJECTIVE_METRIC_ID } from './adaptive-objective'
import type { LoopObservation, ObservationValue } from './adaptive-observation'

const smoke = {
  id: 'smoke',
  probe: { kind: 'command' as const, command: 'smoke', timeoutSeconds: 60 }
}

function measured(n: number, value: number, smokeValue: ObservationValue): EvidenceGroup {
  const iteration = n === 0 ? null : { n, attempt: 0 }
  const reading: ObservationValue = { kind: 'reading', value, unit: 'ms' }
  const values: [string, ObservationValue][] = [
    [OBJECTIVE_METRIC_ID, reading],
    [OBJECTIVE_METRIC_ID, reading],
    [smoke.id, smokeValue]
  ]
  return {
    iteration,
    input: `tree:${n}`,
    observations: values.map(([signalId, taken], index): LoopObservation => ({
      seq: n * 10 + index + 1,
      round: n * 10 + index + 1,
      at: n,
      iteration,
      scope: 'loop',
      objectiveRevision: 1,
      signalId,
      source: { kind: 'command', subject: signalId },
      input: `tree:${n}`,
      value: taken,
      reliability: taken.kind === 'unknown' ? 'unavailable' : 'deterministic',
      evidence: [],
      outputTail: null
    }))
  }
}

it('gives no verdict on a worse number while a constraint could not be read', () => {
  const current = measured(1, 250, { kind: 'unknown', reason: 'timed out' })
  const outcomes = groupOutcomes(
    { version: 1, evidenceScope: 'loop', objective: improveObjective, constraints: [smoke] },
    {
      groups: [measured(0, 200, { kind: 'pass' }), current],
      current,
      settled: [],
      attemptsSince: 1
    }
  )
  expect(outcomes.get(current)).toMatchObject({ verdict: 'regression', known: 'unknown' })
})

it.each([
  ['passed', { kind: 'pass' }, { advanced: true, known: 'progress' }],
  ['failed', { kind: 'fail' }, { advanced: false, known: 'progress' }],
  ['could not be read', { kind: 'unknown', reason: 'timed out' }, { known: 'unknown' }]
] satisfies [string, ObservationValue, object][])(
  'counts a better number whose constraint %s as far as it is known',
  (_name, value, expected) => {
    const groups = [measured(0, 200, { kind: 'pass' }), measured(1, 150, value)]
    const [, current = measured(1, 150, value)] = groups
    const outcomes = groupOutcomes(
      { version: 1, evidenceScope: 'loop', objective: improveObjective, constraints: [smoke] },
      { groups, current, settled: [], attemptsSince: 1 }
    )
    expect(outcomes.get(current)).toMatchObject({ verdict: 'progress', ...expected })
  }
)
