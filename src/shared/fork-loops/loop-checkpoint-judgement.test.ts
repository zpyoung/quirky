import { describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from './adaptive-objective'
import type { ObjectiveExplanation, ObjectiveReading } from './adaptive-observation'
import type { CheckpointMetrics } from './loop-checkpoint'
import { judgeCheckpoint } from './loop-checkpoint-judgement'
import type { LoopRubric } from './loop-rubric'

const comparison: LoopRubric = {
  rubric: {
    version: 1,
    id: 'clarity',
    revision: 1,
    minimumScored: 0,
    criteria: [
      {
        id: 'clear',
        name: 'Clear',
        role: 'mandatory',
        anchors: [
          { score: 0, observable: 'Hard to follow' },
          { score: 1, observable: 'Easy to follow' }
        ],
        passAt: 1,
        evidence: ['text']
      }
    ]
  },
  artifacts: [{ id: 'brief', kind: 'text', path: 'brief.md' }],
  maxSamples: 1,
  pairwise: true
}

const adaptive: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'improve',
    metric: { command: 'score', timeoutSeconds: 60, unit: 'ms', confirmReadings: 1 },
    direction: 'decrease',
    minimumChange: 5,
    comparison
  }
}

const reading = (iteration: number, value: number): ObjectiveReading => ({
  value,
  unit: 'ms',
  readings: 1,
  iteration,
  input: `tree:${iteration}`,
  observations: [iteration]
})
const metrics = (value: number): CheckpointMetrics => ({
  kind: 'reading',
  value,
  unit: 'ms',
  readings: 1
})

function judge(
  progress: ObjectiveExplanation['progress'],
  current: ObjectiveReading,
  incumbent: CheckpointMetrics
) {
  const { standing, leads } = judgeCheckpoint(
    adaptive,
    {
      outcome: 'iterating',
      reason: 'objective-unmet',
      detail: '',
      objectiveRevision: 1,
      scope: 'loop',
      progress,
      unmet: [],
      baseline: reading(0, 100),
      current,
      best: reading(1, 70),
      evidence: [1]
    },
    incumbent,
    {
      iteration: { n: current.iteration ?? 0, attempt: 0 },
      input: current.input,
      protectedPathHits: [],
      uncheckedAttempt: false
    }
  )
  return { standing, leads }
}

describe('a goal whose metric ties are settled by a comparison', () => {
  it('goes back to the version the comparison preferred, not the one the metric ranks first', () => {
    expect(judge('progress', reading(2, 71), metrics(70))).toEqual({
      standing: 'better',
      leads: true
    })
  })

  it('counts a version that lost to the preferred one as worse although the metric ties', () => {
    expect(judge('regression', reading(3, 70.5), metrics(71))).toEqual({
      standing: 'worse',
      leads: false
    })
  })

  it('still measures against the incumbent once the best result was withdrawn', () => {
    expect(judge('regression', reading(3, 85), metrics(95))).toEqual({
      standing: 'better',
      leads: true
    })
  })
})
