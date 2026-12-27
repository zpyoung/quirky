import type { Actor, EvaluationMetric } from '../evidence/evidence-records'
import type { EvaluationRecords } from '../records/evaluation-records'
import type { AnalysisSettings } from './analysis-record'
import { startAnalysis } from './analysis-run'
import { PATTERNS } from './pattern-detectors'
import { TRACE_PATTERNS } from './trace-observations'
import type { AnalysisSnapshot, ObservationWindow } from './run-observation'

const TASK_SUCCESS: EvaluationMetric = {
  id: 'task-success',
  unit: 'share',
  direction: 'maximize',
  tolerance: 0.05,
  limit: null,
  category: 'quality',
  range: { min: 0, max: 1 }
}

/** Success alone: every metric that is added makes each finding harder to confirm. */
const SETTINGS: AnalysisSettings = {
  groupBy: ['project', 'taskClass', 'risk', 'inputRevision'],
  contrasts: [{ kind: 'presence' }],
  metrics: [TASK_SUCCESS],
  minimumTasks: 10,
  minimumCoverage: 0.8,
  confidence: 0.95,
  confounderShareGap: 0.2
}

/** Trace findings also split by model, so a model-specific recovery cannot pass as a pooled one. */
export const TRACE_SETTINGS: AnalysisSettings = {
  ...SETTINGS,
  groupBy: [...SETTINGS.groupBy, 'model'],
  // The taken side is the response being accused: retrying at once, against resetting or gathering context first.
  contrasts: [
    { kind: 'presence' },
    { kind: 'intervention', taken: 'retry', instead: 'context-reset' },
    { kind: 'intervention', taken: 'retry', instead: 'research' }
  ]
}

/** The rules cost nothing, but an analysis has to name a budget. */
const FREE = { limitMicros: 1, remainingMicros: 1, remainingIsUpperBound: false }

function hasTracePatterns({ observations }: AnalysisSnapshot): boolean {
  const ids = new Set(TRACE_PATTERNS.map(({ id }) => id))
  return observations.some(({ signals }) => signals.some(({ pattern }) => ids.has(pattern.id)))
}

export function lookForPatterns(
  records: EvaluationRecords,
  projectKey: string,
  observed: AnalysisSnapshot,
  request: { trigger: 'manual' | 'scheduled'; requestedBy: Actor; window: ObservationWindow },
  now: number
) {
  return startAnalysis(
    records,
    {
      projectKey,
      ...request,
      // The caller has already asked whether the schedule is on.
      schedule: { enabled: request.trigger === 'scheduled' },
      patterns: hasTracePatterns(observed) ? [...PATTERNS, ...TRACE_PATTERNS] : PATTERNS,
      settings: hasTracePatterns(observed) ? TRACE_SETTINGS : SETTINGS,
      budget: FREE
    },
    observed,
    now
  )
}
