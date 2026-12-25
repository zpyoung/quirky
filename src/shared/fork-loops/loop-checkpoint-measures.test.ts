import { describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from './adaptive-objective'
import type { LoopObservation, ObservationValue } from './adaptive-observation'
import { checkpointMeasures } from './loop-checkpoint-measures'

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'improve',
    metric: { command: 'score', timeoutSeconds: 60, unit: 'points' },
    direction: 'increase',
    minimumChange: 1,
    tradeoffs: {
      metrics: [
        {
          id: 'time',
          command: 'time',
          timeoutSeconds: 60,
          unit: 's',
          direction: 'decrease',
          minimumChange: 2
        }
      ]
    }
  }
}
const state = { input: 'tree:a', protectedPathHits: [], uncheckedAttempt: false }

function observed(
  signalId: string,
  value: ObservationValue,
  environment: string | null = 'mac',
  seq = 1
): LoopObservation {
  return {
    seq,
    round: 1,
    at: 0,
    iteration: null,
    scope: 'loop',
    objectiveRevision: 1,
    signalId,
    source: { kind: 'metric', subject: signalId },
    input: 'tree:a',
    value,
    reliability: value.kind === 'unknown' ? 'unavailable' : 'sampled',
    evidence: ['tree:a', ...(environment ? [`environment:${environment}`] : [])],
    outputTail: null
  }
}
const points = (value: number): ObservationValue => ({ kind: 'reading', value, unit: 'points' })

describe('what a checkpoint keeps of its measurements', () => {
  it('keeps the reason of a number nobody read, redacted, and leaves out what was never tried', () => {
    const measures = checkpointMeasures(
      adaptive,
      [
        observed('metric', points(80), 'mac', 1),
        observed('metric', points(82), 'mac', 2),
        observed('time', { kind: 'unknown', reason: 'failed with token=hunter2secret' }, 'mac', 3)
      ],
      state
    )
    expect(measures).toMatchObject({
      environment: 'mac',
      doubts: [],
      metrics: { metric: { unit: 'points', readings: [80, 82], reason: null, evidence: [1, 2] } }
    })
    expect(measures?.metrics.time).toMatchObject({ readings: [], evidence: [3] })
    expect(measures?.metrics.time?.reason).toContain('failed with')
    expect(measures?.metrics.time?.reason).not.toContain('hunter2secret')
    expect(checkpointMeasures(adaptive, [], state)?.metrics).toEqual({})
  })

  it.each([
    ['another machine', 'linux'],
    ['a machine nobody recorded', null]
  ])('names no machine when a reading came from %s', (_, other) => {
    const readings = [
      observed('metric', points(80), 'mac', 1),
      observed('metric', points(80), other, 2)
    ]
    expect(checkpointMeasures(adaptive, readings, state)?.environment).toBeNull()
  })

  it('says what is in doubt about the files, and counts no reading of files it cannot name', () => {
    expect(
      checkpointMeasures(adaptive, [observed('metric', points(80))], {
        input: null,
        protectedPathHits: ['.env'],
        uncheckedAttempt: true
      })
    ).toMatchObject({
      doubts: ['workspace-unknown', 'protected-paths', 'attempt-unfinished'],
      metrics: { metric: { readings: [] } }
    })
  })

  it('keeps nothing for a goal without trade-offs', () => {
    const { objective } = adaptive
    const plain =
      objective.kind === 'improve'
        ? { ...adaptive, objective: { ...objective, tradeoffs: undefined } }
        : adaptive
    expect(checkpointMeasures(plain, [observed('metric', points(80))], state)).toBeNull()
  })
})
