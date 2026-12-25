import { describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from './adaptive-objective'
import type { LoopObservation, ObjectiveExplanation } from './adaptive-observation'
import { describeObjectiveForWorker } from './adaptive-worker-status'

const ADAPTIVE: AdaptiveLoopConfig = {
  version: 1,
  evidenceScope: 'loop',
  objective: {
    kind: 'complete',
    signals: [
      {
        id: 'quality',
        label: 'A sourced brief',
        required: true,
        runWhen: 'every-iteration',
        probe: { kind: 'evaluator', condition: 'unused' }
      }
    ]
  }
}

function status(kind: 'failed' | 'unavailable'): string {
  const observation: LoopObservation = {
    seq: 1,
    round: 1,
    at: 0,
    iteration: { n: 1, attempt: 0 },
    scope: 'loop',
    objectiveRevision: 1,
    signalId: 'quality',
    source: { kind: 'rubric', subject: 'rubric:brief@1' },
    input: 'tree:a',
    value:
      kind === 'failed'
        ? { kind: 'fail', detail: 'mandatory_failed:sources' }
        : { kind: 'unknown', reason: 'the workspace changed while it was being checked' },
    reliability: kind === 'failed' ? 'judged' : 'unavailable',
    evidence: [],
    outputTail:
      'How your last work was judged:\n- Met: Tone (required)\n- Not met: Sources (required)'
  }
  const explanation: ObjectiveExplanation = {
    outcome: 'iterating',
    reason: 'objective-unmet',
    detail: '',
    objectiveRevision: 1,
    scope: 'loop',
    progress: null,
    unmet: [{ kind: 'signal', id: 'quality', status: kind }],
    baseline: null,
    current: null,
    best: null,
    evidence: [1]
  }
  return describeObjectiveForWorker(ADAPTIVE, explanation, [observation]).join('\n')
}

describe('rubric feedback in the next prompt', () => {
  it('shows a judgment that counts in full', () => {
    expect(status('failed')).toContain('- Met: Tone')
  })

  it('shows no pass from a judgment that was spoiled', () => {
    const text = status('unavailable')

    expect(text).toContain(
      'Could not be checked: A sourced brief\nNothing below counts as passing.'
    )
    expect(text).toContain('- Not met: Sources')
    expect(text).not.toContain('- Met:')
  })
})
