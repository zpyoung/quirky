import { canonicalJson } from '@quirky/plugin-sdk/canonical-json'
import { canonicalDigest } from '../evidence/canonical-digest'
import { spendProblem, type SpendUsage } from './authorized-spend'
import type { ObservationWindow, PatternRef } from './run-observation'

export type AnalysisRequest = {
  schedule: { enabled: boolean }
  trigger: 'manual' | 'scheduled'
  window: ObservationWindow
  /** IDs of analyses that have started and may still finish. */
  running: readonly string[]
  /** IDs of analyses that finished. An interrupted one is not listed and runs again. */
  completed: readonly string[]
  snapshotDigest: string
  patterns: readonly PatternRef[]
  /** Digest of the grouping, contrasts and support policy, which also decide the result. */
  settingsDigest: string
  budget: SpendUsage | null
  now: number
}

export type AnalysisPlan =
  | { kind: 'run'; analysisId: string }
  | { kind: 'skip'; reason: string; analysisId: string | null }

export function planAnalysis(request: AnalysisRequest): AnalysisPlan {
  const { window, patterns, snapshotDigest, settingsDigest } = request
  const skip = (reason: string, analysisId: string | null = null): AnalysisPlan => ({
    kind: 'skip',
    reason,
    analysisId
  })
  if (request.trigger === 'scheduled' && !request.schedule.enabled) {
    return skip('schedule_disabled')
  }
  if (window.from >= window.to) {
    return skip('window_empty')
  }
  if (window.to > request.now) {
    return skip('window_still_open')
  }
  if (patterns.length === 0) {
    return skip('no_patterns')
  }
  const versions = [...new Set(patterns.map(canonicalJson))].sort()
  const content = { snapshotDigest, window, patterns: versions, settingsDigest }
  const analysisId = `analysis_${canonicalDigest('analysis', content).slice(0, 40)}`
  if (request.completed.includes(analysisId)) {
    return skip('already_analyzed', analysisId)
  }
  if (request.running.includes(analysisId)) {
    return skip('already_running', analysisId)
  }
  const problem = spendProblem(request.budget)
  return problem === null ? { kind: 'run', analysisId } : skip(problem.code, analysisId)
}
