import { describe, expect, it } from 'vitest'
import type { AdaptiveLoopConfig } from './adaptive-objective'
import type { LoopObservation, ObjectiveExplanation } from './adaptive-observation'
import { makeExplanation } from './adaptive-loop.test-fixture'
import { describeObjectiveFailures, describeObjectiveGoal } from './adaptive-worker-status'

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
  return describeObjectiveFailures(ADAPTIVE, explanation, [observation]).join('\n')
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

it('tells the worker what else is measured and how far it may go, never what was unread as a number', () => {
  const reading = (seq: number, value: number): LoopObservation => ({
    seq,
    round: 1,
    at: 0,
    iteration: { n: 1, attempt: 0 },
    scope: 'loop',
    objectiveRevision: 1,
    signalId: 'time',
    source: { kind: 'metric', subject: 'time' },
    input: 'tree:a',
    value: { kind: 'reading', value, unit: 's' },
    reliability: 'sampled',
    evidence: [],
    outputTail: null
  })
  const metric = { command: 'x', timeoutSeconds: 60, unit: 's', minimumChange: 1 }
  const config: AdaptiveLoopConfig = {
    version: 1,
    evidenceScope: 'loop',
    objective: {
      kind: 'improve',
      metric: { command: 'score', timeoutSeconds: 60, unit: 'points' },
      direction: 'increase',
      minimumChange: 1,
      tradeoffs: {
        metrics: [
          { ...metric, id: 'time', label: 'Duration', direction: 'decrease', limit: 20 },
          { ...metric, id: 'cost', label: 'Cost', direction: 'decrease' }
        ]
      }
    }
  }
  const lines = describeObjectiveGoal(config, makeExplanation(), [reading(1, 14), reading(2, 16)])
  expect(lines).toContain('Also measured: Duration 15 s (lower is better, at most 20 s).')
  expect(lines).toContain('Also measured: Cost unknown (lower is better).')
})
