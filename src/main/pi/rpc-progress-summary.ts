// The live trajectory summary (FAB-69/72): one bounded derivation of the host progress
// observer's sanitized events and findings, plus context and spend snapshots. The inspector
// panel and the inspect_progress/inspect_cost tools read this same shape, so they cannot
// disagree. Self-inspection calls never enter the matcher; their real cost still flows through
// the ordinary usage accounting.

import type {
  ProgressFinding,
  ProgressMatchEvent,
  ProgressMatchResult
} from '../../packages/plugin-sdk/progress-matcher'

/** Tools that only read this summary or history; excluded from retry detection. */
export const TRAJECTORY_INSPECTION_TOOLS: Readonly<Record<string, true>> = {
  inspect_progress: true,
  inspect_cost: true,
  find_similar_runs: true,
  find_recoveries: true,
  compare_runs: true,
  inspect_timeline: true,
  inspect_cohort: true
}

export type TrajectoryLiveContext = {
  windowTokens: number | null
  usedTokens: number | null
  cacheReadTokens: number | null
  cacheWriteTokens: number | null
}

export type TrajectoryLiveSpend = {
  /** Estimated USD, or null when no price is known. Null is unknown, never free. */
  usd: number | null
  /** True when some message had no known price, so any total is too low. */
  unpricedMessages: boolean
}

export type TrajectoryLiveAttempt = {
  label: string
  calls: number
  failed: number
  succeeded: number
  unknown: number
  lastAt: number | null
  lastMeaningfulChangeAt: number | null
}

export type TrajectoryLiveEvidenceEvent = {
  id: string
  actor: string
  kind: string
  outcome: string
  at: number | null
}

export type TrajectoryLiveFinding = {
  pattern: ProgressFinding['pattern']
  status: ProgressFinding['status']
  confidence: ProgressFinding['confidence']
  reason: string
  evidence: string[]
  attempts: string[]
  count: number
  evidenceEvents: TrajectoryLiveEvidenceEvent[]
  evidenceTotal: number
}

export type TrajectoryLiveSummary = {
  version: 1
  capturedAt: number
  objective: number
  coverage: { complete: boolean; gaps: string[]; ending: string }
  totals: { calls: number; failed: number; recovered: number; redundant: number }
  attempts: TrajectoryLiveAttempt[]
  findings: TrajectoryLiveFinding[]
  context: TrajectoryLiveContext
  spend: TrajectoryLiveSpend
}

export type TrajectoryLiveInput = {
  events: readonly ProgressMatchEvent[]
  result: ProgressMatchResult
  objective: number
  context: TrajectoryLiveContext
  spend: TrajectoryLiveSpend
  capturedAt: number
}

const MAX_FINDINGS = 16
const MAX_EVIDENCE = 8
const MAX_ATTEMPTS = 16
const MAX_EVIDENCE_EVENTS = 6
const MAX_FINDINGS_WITH_EVENTS = 6

/** One derivation for panel and tools: counts by objective window, findings bounded for the wire. */
export function summarizeProgress(input: TrajectoryLiveInput): TrajectoryLiveSummary {
  const byScope = new Map<string, TrajectoryLiveAttempt & { scope: string }>()
  for (const event of input.events) {
    let attempt = byScope.get(event.scope)
    if (!attempt) {
      attempt = {
        scope: event.scope,
        label: `request ${byScope.size + 1}`,
        calls: 0,
        failed: 0,
        succeeded: 0,
        unknown: 0,
        lastAt: null,
        lastMeaningfulChangeAt: null
      }
      byScope.set(event.scope, attempt)
    }
    if (event.kind !== 'gap') {
      attempt.calls += 1
      if (event.outcome === 'failed') {
        attempt.failed += 1
      } else if (event.outcome === 'succeeded') {
        attempt.succeeded += 1
      } else {
        attempt.unknown += 1
      }
    }
    if (event.at !== null) {
      attempt.lastAt = event.at
    }
    if (event.materialChange === true || event.checkDelta === 'improved') {
      attempt.lastMeaningfulChangeAt = event.at
    }
  }
  const allAttempts = [...byScope.values()]
  const attempts = allAttempts.slice(0, MAX_ATTEMPTS).map((attempt) => ({
    label: attempt.label,
    calls: attempt.calls,
    failed: attempt.failed,
    succeeded: attempt.succeeded,
    unknown: attempt.unknown,
    lastAt: attempt.lastAt,
    lastMeaningfulChangeAt: attempt.lastMeaningfulChangeAt
  }))
  const eventsById = new Map(input.events.map((event) => [event.id, event]))
  const findings = input.result.findings.slice(0, MAX_FINDINGS).map((finding, index) => ({
    pattern: finding.pattern,
    status: finding.status,
    confidence: finding.confidence,
    reason: finding.reason,
    evidence: finding.evidence.slice(0, MAX_EVIDENCE),
    evidenceEvents:
      index < MAX_FINDINGS_WITH_EVENTS
        ? finding.evidence.slice(0, MAX_EVIDENCE_EVENTS).flatMap((id) => {
            const event = eventsById.get(id)
            return event
              ? [
                  {
                    id: event.id,
                    actor: event.actor,
                    kind: event.kind,
                    outcome: event.outcome,
                    at: event.at
                  }
                ]
              : []
          })
        : [],
    evidenceTotal: finding.evidence.length,
    attempts: finding.attempts.slice(0, MAX_EVIDENCE),
    count: finding.count
  }))
  const redundant = input.result.findings
    .filter((finding) => finding.status === 'open')
    .filter(
      (finding) =>
        finding.pattern === 'identical-failure-retry' || finding.pattern === 'unchanged-read'
    )
    .reduce((sum, finding) => sum + finding.count, 0)
  return {
    version: 1,
    capturedAt: input.capturedAt,
    objective: input.objective,
    coverage: {
      complete: input.result.coverage.complete,
      gaps: [...input.result.coverage.gaps],
      ending: input.result.coverage.ending
    },
    totals: {
      calls: allAttempts.reduce((sum, attempt) => sum + attempt.calls, 0),
      failed: allAttempts.reduce((sum, attempt) => sum + attempt.failed, 0),
      recovered: input.result.findings.filter((finding) => finding.status === 'recovered').length,
      redundant
    },
    attempts,
    findings,
    context: { ...input.context },
    spend: { ...input.spend }
  }
}
export type TrajectoryLiveSource = {
  isEnabled(): boolean
  events(): readonly ProgressMatchEvent[]
  result(): ProgressMatchResult
  objectiveIndex(): number
}

export type TrajectoryLiveSnapshot = {
  context: TrajectoryLiveContext
  spend: TrajectoryLiveSpend
}

export function liveTrajectorySummary(
  source: TrajectoryLiveSource | null | undefined,
  snapshot: TrajectoryLiveSnapshot | null | undefined,
  capturedAt: number
): TrajectoryLiveSummary | null {
  if (!source || !snapshot || !source.isEnabled()) {
    return null
  }
  return summarizeProgress({
    events: source.events(),
    result: source.result(),
    objective: source.objectiveIndex(),
    context: snapshot.context,
    spend: snapshot.spend,
    capturedAt
  })
}

export function publishTrajectoryLiveSummary(
  source: TrajectoryLiveSource | null | undefined,
  snapshot: TrajectoryLiveSnapshot | null | undefined,
  capturedAt: number,
  publish: (summary: TrajectoryLiveSummary | null) => void
): void {
  publish(liveTrajectorySummary(source, snapshot, capturedAt))
}
