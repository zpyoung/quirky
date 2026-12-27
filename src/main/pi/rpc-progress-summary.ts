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
  /** Attempt the call belongs to, when the matcher carried one. */
  attempt: string | null
  /** Digest/token of the snapshot the call ran against (its affected revision), when known. */
  revision: string | null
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

/** One finding's full published evidence overflow, on its own agent-data key. */
export type TrajectoryLiveEvidencePage = {
  pattern: string
  status: string
  attempts: string[]
  count: number
  evidenceTotal: number
  events: TrajectoryLiveEvidenceEvent[]
}

export type TrajectoryLiveEvidencePages = {
  version: 1
  capturedAt: number
  pages: TrajectoryLiveEvidencePage[]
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
const MAX_EVIDENCE_PAGES = 8
const MAX_PAGE_EVENTS = 48
const MAX_TOKEN_LENGTH = 128

const boundedToken = (value: string | null): string | null =>
  typeof value === 'string' && value !== '' && value.length > MAX_TOKEN_LENGTH ? null : value

function evidenceEventOf(event: {
  id: string
  actor: string
  kind: string
  outcome: string
  at: number | null
  attempt: string | null
  input: string | null
}): TrajectoryLiveEvidenceEvent {
  return {
    id: event.id,
    actor: event.actor,
    kind: event.kind,
    outcome: event.outcome,
    at: event.at,
    attempt: boundedToken(event.attempt),
    revision: boundedToken(event.input)
  }
}

/**
 * Evidence the summary had to truncate, paged on a separate key so the summary itself stays
 * small enough to survive on older and paired clients (FAB-69). Only this session's own
 * sanitized live events, resolved host-side; the view never asks the host for a page.
 */
export function summarizeEvidencePages(
  input: Pick<TrajectoryLiveInput, 'events' | 'result' | 'capturedAt'>
): TrajectoryLiveEvidencePages {
  const eventsById = new Map(input.events.map((event) => [event.id, event]))
  const pages: TrajectoryLiveEvidencePage[] = []
  input.result.findings.slice(0, MAX_FINDINGS).forEach((finding, index) => {
    const truncated =
      index >= MAX_FINDINGS_WITH_EVENTS || finding.evidence.length > MAX_EVIDENCE_EVENTS
    if (!truncated || pages.length >= MAX_EVIDENCE_PAGES) {
      return
    }
    const seen = new Set<string>()
    const events: TrajectoryLiveEvidenceEvent[] = []
    for (const id of finding.evidence.slice(0, MAX_PAGE_EVENTS)) {
      if (seen.has(id)) {
        continue
      }
      seen.add(id)
      const event = eventsById.get(id)
      if (event) {
        events.push(evidenceEventOf(event))
      }
    }
    if (events.length > 0) {
      pages.push({
        pattern: finding.pattern,
        status: finding.status,
        attempts: finding.attempts.slice(0, MAX_EVIDENCE),
        count: finding.count,
        evidenceTotal: finding.evidence.length,
        events
      })
    }
  })
  return { version: 1, capturedAt: input.capturedAt, pages }
}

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
            return event ? [evidenceEventOf(event)] : []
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

export function liveTrajectoryEvidencePages(
  source: TrajectoryLiveSource | null | undefined,
  capturedAt: number
): TrajectoryLiveEvidencePages | null {
  if (!source || !source.isEnabled()) {
    return null
  }
  return summarizeEvidencePages({
    events: source.events(),
    result: source.result(),
    capturedAt
  })
}

export function publishTrajectoryLiveSummary(
  source: TrajectoryLiveSource | null | undefined,
  snapshot: TrajectoryLiveSnapshot | null | undefined,
  capturedAt: number,
  publish: (both: {
    summary: TrajectoryLiveSummary | null
    pages: TrajectoryLiveEvidencePages | null
  }) => void
): void {
  // Revocation/off clears the pages with the summary; never a stale page without its summary.
  publish({
    summary: liveTrajectorySummary(source, snapshot, capturedAt),
    pages: liveTrajectoryEvidencePages(source, capturedAt)
  })
}

/** Publishes both agent-data keys for one session; a null clears its key (revocation/off). */
export function publishTrajectoryLiveData(
  source: TrajectoryLiveSource | null | undefined,
  snapshot: TrajectoryLiveSnapshot | null | undefined,
  capturedAt: number,
  publish: (key: string, value: TrajectoryLiveSummary | TrajectoryLiveEvidencePages | null) => void
): void {
  publishTrajectoryLiveSummary(source, snapshot, capturedAt, ({ summary, pages }) => {
    publish('trajectory:summary', summary)
    publish('trajectory:evidence', pages)
  })
}
