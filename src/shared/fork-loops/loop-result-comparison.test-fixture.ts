import type { ImproveObjective } from './adaptive-objective'
import type {
  LoopCheckpointView,
  LoopComparedMeasure,
  LoopComparedResult,
  LoopResultComparison
} from './loop-checkpoint'

/** Quality in points, higher is better, traded for a duration in seconds. */
export const tradeoffObjective: ImproveObjective = {
  kind: 'improve',
  metric: { label: 'Quality', command: 'node score.mjs', timeoutSeconds: 60, unit: 'points' },
  direction: 'increase',
  minimumChange: 1,
  tradeoffs: {
    metrics: [
      {
        id: 'time',
        label: 'Duration',
        command: 'node time.mjs',
        timeoutSeconds: 60,
        unit: 's',
        direction: 'decrease',
        minimumChange: 2
      }
    ]
  }
}

function measure(value: number | null): LoopComparedMeasure {
  return value === null
    ? {
        value,
        low: null,
        high: null,
        readings: 0,
        needed: 2,
        reason: 'no number was printed'
      }
    : { value, low: value, high: value, readings: 2, needed: 2, reason: null }
}

export function comparedResult(
  checkpoint: number,
  [quality, time]: readonly [number | null, number | null],
  overrides: Partial<LoopComparedResult> = {}
): LoopComparedResult {
  const standing = overrides.standing ?? (time === null ? 'inconclusive' : 'frontier')
  return {
    checkpoint,
    replaces: [],
    standing,
    selectable: standing === 'frontier' || standing === 'inconclusive' || standing === 'dominated',
    reasons: time === null ? [{ code: 'metric_unknown', subject: 'time' }] : [],
    dominatedBy: [],
    tiedWith: [],
    uncertainAgainst: [],
    measures: { metric: measure(quality), time: measure(time) },
    spendingIsKnown: false,
    ...overrides
  }
}

export function comparisonOf(
  results: LoopComparedResult[],
  overrides: Partial<LoopResultComparison> = {}
): LoopResultComparison {
  return {
    metrics: [
      {
        id: 'metric',
        label: 'Quality',
        unit: 'points',
        direction: 'increase',
        minimumChange: 1,
        limit: null
      },
      {
        id: 'time',
        label: 'Duration',
        unit: 's',
        direction: 'decrease',
        minimumChange: 2,
        limit: null
      }
    ],
    order: null,
    baseline: results[0]?.checkpoint ?? null,
    current: results.at(-1)?.checkpoint ?? null,
    results,
    selection: { kind: 'none', reason: 'no_eligible_candidate' },
    choice: null,
    ...overrides
  }
}

export function checkpointView(
  checkpoint: number,
  overrides: Partial<LoopCheckpointView> = {}
): LoopCheckpointView {
  return {
    reference: {
      version: 1,
      loopId: 'loop-1',
      checkpoint,
      objectiveRevision: 1,
      scope: 'loop',
      attempt: { n: checkpoint, attempt: 0 },
      input: `tree:${checkpoint}`,
      outputs: null,
      epoch: 0
    },
    at: checkpoint * 1000,
    roles: [],
    parent: null,
    restoredFrom: null,
    metrics: null,
    standing: 'unknown',
    evidence: [],
    unmet: [],
    eligible: true,
    ineligibleReason: null,
    withdrawnReason: null,
    cost: { iterationsCompleted: checkpoint, activeMs: 1000, costUsd: 0.4 },
    recovery: { state: 'full', reasons: [] },
    ...overrides
  }
}
