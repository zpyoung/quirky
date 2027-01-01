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
import { AGENT_DATA_VALUE_MAX_BYTES } from '../../shared/agent-session-agent-data'
import { jsonBytes } from '../native-chat/agent-session-wire/json-string-shortening'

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
  /**
   * Trusted observed revision when a source actually observed one; otherwise null (unknown).
   * Live events carry no workspace revision, so this is null on the live path. Never the
   * call's input token: that is a path, working-directory or label digest (see below).
   */
  revision: string | null
  /** Digest of the call's input target (path, working directory or label); a fingerprint only. */
  inputFingerprint: string | null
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
  /** Immutable identity of this publication; evidence pages bind only to the same generation. */
  generation: string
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
  generation: string
  pages: TrajectoryLiveEvidencePage[]
}

export type TrajectorySpendGroupView = { currency: string; micros: string; requests: number }

export type TrajectoryAttemptHandle = { run: string; attempt: string }

/**
 * The bounded projection of one already user-requested history answer (compare, similar or
 * recoveries) for the inspector's drilldown. Only typed summaries and attempt handles leave
 * the host: no project or host scope, no raw steps, no stored text beyond the contract's
 * bounded explanations. The host-module builds it only from an answer it just served.
 * `objective`, `generation` and `seq` are captured when the query starts; the query token
 * that proves session-instance authority stays host-side and is never published.
 */
export type TrajectoryComparisonProjection =
  | {
      version: 1
      kind: 'compare'
      generation: string | null
      objective: number | null
      seq: number
      capturedAt: number
      left: TrajectoryAttemptHandle
      right: TrajectoryAttemptHandle
      commonSteps: number
      firstDivergence: {
        leftIndex: number | null
        rightIndex: number | null
        leftKey: string | null
        rightKey: string | null
      }
      leftOnly: { keys: string[]; total: number }
      rightOnly: { keys: string[]; total: number }
      spend: {
        sharedPrefixSteps: number
        combined: TrajectorySpendGroupView[]
        left: TrajectorySpendGroupView[]
        right: TrajectorySpendGroupView[]
      }
      coverage: { gaps: string[]; leftGaps: string[]; rightGaps: string[] }
    }
  | {
      version: 1
      kind: 'similar'
      mode: 'similar' | 'recoveries'
      generation: string | null
      objective: number | null
      seq: number
      capturedAt: number
      searchedAttempts: number
      eligibleAttempts: number
      dedupedAttempts: number
      insufficientEvidence: boolean
      matches: {
        handle: TrajectoryAttemptHandle
        score: number
        recovery: string | null
        explanations: string[]
        mismatches: string[]
        spend: TrajectorySpendGroupView[]
      }[]
    }

export type TrajectoryLiveInput = {
  events: readonly ProgressMatchEvent[]
  result: ProgressMatchResult
  objective: number
  context: TrajectoryLiveContext
  spend: TrajectoryLiveSpend
  capturedAt: number
  generation?: string
}

const MAX_FINDINGS = 16
const MAX_EVIDENCE = 8
const MAX_ATTEMPTS = 16
const MAX_EVIDENCE_EVENTS = 6
const MAX_FINDINGS_WITH_EVENTS = 6
const MAX_EVIDENCE_PAGES = 8
const MAX_PAGE_EVENTS = 48
const MAX_TOKEN_LENGTH = 128
// The evidence key must survive agent-data transport whole: one value is cut at
// AGENT_DATA_VALUE_MAX_BYTES and a cut JSON payload cannot be paged at all, so the
// published pages budget to that cap with headroom for the envelope.
const PAGES_BYTE_BUDGET = AGENT_DATA_VALUE_MAX_BYTES - 1024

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
    // No trusted observed revision exists on the live event path; event.input is a
    // path/working-directory/label digest, published as a fingerprint, never a revision.
    revision: null,
    inputFingerprint: boundedToken(event.input)
  }
}

/**
 * The one bounded derivation behind both keys: one walk over the events, one id map.
 * Evidence the summary truncates is paged on its own key so the summary itself stays small
 * enough to survive on older and paired clients (FAB-69). Only this session's own sanitized
 * live events, resolved host-side; the view never asks the host for a page. Pages fit the
 * agent-data value cap by construction (see PAGES_BYTE_BUDGET).
 */
export function deriveLiveSummary(input: TrajectoryLiveInput): {
  summary: TrajectoryLiveSummary
  pages: TrajectoryLiveEvidencePages
} {
  const generation =
    boundedToken(input.generation ?? null) ?? `${input.objective}:${input.capturedAt}`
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
    // The host's own notes aren't calls, and a delegate reports its one call twice.
    if (event.actor !== 'host' && event.phase !== 'start') {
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
  const pages: TrajectoryLiveEvidencePage[] = []
  let pagesBytes = jsonBytes({ version: 1, capturedAt: input.capturedAt, generation, pages: [] })
  input.result.findings.slice(0, MAX_FINDINGS).forEach((finding, index) => {
    const truncated =
      index >= MAX_FINDINGS_WITH_EVENTS || finding.evidence.length > MAX_EVIDENCE_EVENTS
    if (!truncated || pages.length >= MAX_EVIDENCE_PAGES) {
      return
    }
    const seen = new Set<string>()
    const events: TrajectoryLiveEvidenceEvent[] = []
    let cost = jsonBytes({
      pattern: finding.pattern,
      status: finding.status,
      attempts: finding.attempts.slice(0, MAX_EVIDENCE),
      count: finding.count,
      evidenceTotal: finding.evidence.length,
      events: []
    })
    for (const id of finding.evidence.slice(0, MAX_PAGE_EVENTS)) {
      if (seen.has(id)) {
        continue
      }
      seen.add(id)
      const event = eventsById.get(id)
      if (!event) {
        continue
      }
      const mapped = evidenceEventOf(event)
      const eventBytes = jsonBytes(mapped) + 1
      if (pagesBytes + cost + eventBytes > PAGES_BYTE_BUDGET) {
        break
      }
      cost += eventBytes
      events.push(mapped)
    }
    if (events.length > 0) {
      pagesBytes += cost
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
  const redundant = input.result.findings
    .filter((finding) => finding.status === 'open')
    .filter(
      (finding) =>
        finding.pattern === 'identical-failure-retry' || finding.pattern === 'unchanged-read'
    )
    .reduce((sum, finding) => sum + finding.count, 0)
  const summary: TrajectoryLiveSummary = {
    version: 1,
    capturedAt: input.capturedAt,
    generation,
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
  return {
    summary,
    pages: { version: 1, capturedAt: input.capturedAt, generation, pages }
  }
}

/** One derivation for panel and tools: counts by objective window, findings bounded for the wire. */
export function summarizeProgress(input: TrajectoryLiveInput): TrajectoryLiveSummary {
  return deriveLiveSummary(input).summary
}

/** Evidence overflow only; the publish path uses deriveLiveSummary so events walk once. */
export function summarizeEvidencePages(
  input: Pick<TrajectoryLiveInput, 'events' | 'result' | 'capturedAt' | 'generation'>
): TrajectoryLiveEvidencePages {
  return deriveLiveSummary({
    ...input,
    objective: 0,
    context: {
      windowTokens: null,
      usedTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null
    },
    spend: { usd: null, unpricedMessages: true }
  }).pages
}

export type TrajectoryLiveSource = {
  isEnabled(): boolean
  events(): readonly ProgressMatchEvent[]
  result(): ProgressMatchResult
  objectiveIndex(): number
  /** Immutable publication identity (objective and call ordinal); falls back to captured state. */
  generation?: () => string
  /** Revoked evidence with nothing newly observed since; publishing would revive an empty shell. */
  isRevokedEmpty?: () => boolean
}

export type TrajectoryLiveSnapshot = {
  context: TrajectoryLiveContext
  spend: TrajectoryLiveSpend
}

/**
 * Both keys from one snapshot of the event list and one derivation. When the summary is
 * unavailable (off, revoked, no snapshot) the pages are unavailable with it, so a stale
 * page can never outlive the grant that produced it.
 */
export function liveTrajectoryData(
  source: TrajectoryLiveSource | null | undefined,
  snapshot: TrajectoryLiveSnapshot | null | undefined,
  capturedAt: number
): { summary: TrajectoryLiveSummary; pages: TrajectoryLiveEvidencePages } | null {
  if (!source || !snapshot || !source.isEnabled() || source.isRevokedEmpty?.()) {
    return null
  }
  const events = source.events()
  const objective = source.objectiveIndex()
  const generation =
    boundedToken(source.generation?.() ?? null) ?? `${objective}:${events.length}:${capturedAt}`
  return deriveLiveSummary({
    events,
    result: source.result(),
    objective,
    context: snapshot.context,
    spend: snapshot.spend,
    capturedAt,
    generation
  })
}

export function liveTrajectorySummary(
  source: TrajectoryLiveSource | null | undefined,
  snapshot: TrajectoryLiveSnapshot | null | undefined,
  capturedAt: number
): TrajectoryLiveSummary | null {
  return liveTrajectoryData(source, snapshot, capturedAt)?.summary ?? null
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
  const data = liveTrajectoryData(source, snapshot, capturedAt)
  publish({ summary: data?.summary ?? null, pages: data?.pages ?? null })
}

/**
 * Publishes the stored comparison projection beside the summary exactly as captured, and
 * returns what to keep holding. It is shown only while the live summary is the same proved
 * objective window it was captured in; without live data (off, revoked, no snapshot) or
 * after the objective moved on it is dropped and its key cleared, so a stale answer can
 * never acquire fresh authority by being republished later.
 */
export function publishTrajectoryComparisonData(
  stored: TrajectoryComparisonProjection | null,
  data: { summary: TrajectoryLiveSummary; pages: TrajectoryLiveEvidencePages } | null,
  publish: (key: string, value: TrajectoryComparisonProjection | null) => void
): TrajectoryComparisonProjection | null {
  if (
    !stored ||
    !data ||
    stored.objective === null ||
    data.summary.objective !== stored.objective
  ) {
    publish('trajectory:comparison', null)
    return null
  }
  publish('trajectory:comparison', stored)
  return stored
}

/** All three keys from one derivation: summary, evidence pages and the stored comparison. */
export function publishTrajectoryLiveDataWithComparison(
  source: TrajectoryLiveSource | null | undefined,
  snapshot: TrajectoryLiveSnapshot | null | undefined,
  capturedAt: number,
  stored: TrajectoryComparisonProjection | null,
  publish: (
    key: string,
    value:
      | TrajectoryLiveSummary
      | TrajectoryLiveEvidencePages
      | TrajectoryComparisonProjection
      | null
  ) => void
): { comparison: TrajectoryComparisonProjection | null; live: boolean } {
  const data = liveTrajectoryData(source, snapshot, capturedAt)
  publish('trajectory:summary', data?.summary ?? null)
  publish('trajectory:evidence', data?.pages ?? null)
  return {
    comparison: publishTrajectoryComparisonData(stored, data, (key, value) => publish(key, value)),
    live: data !== null
  }
}

/** Host-side-only query authority: the single pending token object, never serialized. */
export type TrajectoryQueryToken = { seq: number }

/**
 * One session's live publication state: the summary, pages and the stored comparison
 * projection, published together so a comparison can never outlive its grant or session.
 * Query authority is issued here at query start (beginQuery): only the pending token
 * object may answer, once, and a null-live publish or invalidation expires it.
 */
export function trajectoryLivePublisher(
  sourceOf: () => TrajectoryLiveSource | null,
  snapshotOf: () => TrajectoryLiveSnapshot | null,
  publish: (key: string, value: unknown) => void
) {
  let issuedSeq = -1
  let pending: TrajectoryQueryToken | null = null
  let boundScope: string | null = null
  let comparison: TrajectoryComparisonProjection | null = null
  const publishAll = (): void => {
    const outcome = publishTrajectoryLiveDataWithComparison(
      sourceOf(),
      snapshotOf(),
      Date.now(),
      comparison,
      publish
    )
    comparison = outcome.comparison
    pending = outcome.live ? pending : null
  }
  return {
    summary: (): TrajectoryLiveSummary | null =>
      liveTrajectorySummary(sourceOf(), snapshotOf(), Date.now()),
    publish: publishAll,
    beginQuery: (): TrajectoryQueryToken => {
      issuedSeq += 1
      pending = { seq: issuedSeq }
      return pending
    },
    project: (
      next: TrajectoryComparisonProjection | null,
      token: TrajectoryQueryToken | null,
      scope?: string | null
    ): void => {
      if (token === null || token !== pending) {
        return
      }
      pending = null
      if (scope) {
        boundScope = scope
      }
      comparison = next
      publishAll()
    },
    invalidateFor: (scope: string): void => {
      // An empty scope is the all-grants sentinel (service shutdown, unknown identity): fail closed.
      if (scope !== '' && boundScope !== null && boundScope !== scope) {
        return
      }
      pending = null
      boundScope = null
      comparison = null
      publish('trajectory:comparison', null)
    },
    expire: (): void => {
      pending = null
    }
  }
}

export type TrajectoryLivePublisher = ReturnType<typeof trajectoryLivePublisher>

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
