// The live trajectory inspector (FAB-69): a compact strip plus collapsible panel over the
// host-published trajectory summary and its evidence pages. It draws only bounded agent-data.
// Boundary (FAB-69/71/74): chat-view kit v1 has no host invoke, so this view cannot call the
// scoped history service (timeline/compare over Observe) the way the Pi tools do through the
// bridge; sending a chat message to ask would be an unsolicited session request. The host
// therefore publishes this session's own sanitized evidence overflow on trajectory:evidence,
// and paging, selected-call navigation and comparison here run over published evidence only.
// A history answer the user already requested through the Pi tools is projected the same way
// on trajectory:comparison (bounded handles and summaries, bound to the summary's objective)
// for local drilldown; opening it never starts a model turn.
// With no summary (observation off, older host, paired client) it renders nothing and the
// concise status strip and built-in chat remain the fallback.

import { useState } from 'react'
import { useAgentData } from '@quirky/plugin-sdk/chat-view'

type LiveAttempt = {
  label: string
  calls: number
  failed: number
  succeeded: number
  unknown: number
  lastMeaningfulChangeAt: number | null
}

type LiveEvidenceEvent = {
  id: string
  actor: string
  kind: string
  outcome: string
  at: number | null
  attempt: string | null
  revision: string | null
  inputFingerprint: string | null
}

type LiveFinding = {
  pattern: string
  status: string
  confidence: string
  reason: string
  attempts: string[]
  evidence: string[]
  evidenceEvents: LiveEvidenceEvent[]
  evidenceTotal: number
  count: number
}

type LiveEvidencePage = {
  pattern: string
  status: string
  attempts: string[]
  count: number
  evidenceTotal: number
  events: LiveEvidenceEvent[]
  generation: string | null
}

type LiveSummary = {
  generation: string | null
  objective: number | null
  totals: { calls: number; failed: number; recovered: number; redundant: number }
  coverage: { complete: boolean; gaps: string[]; ending: string }
  attempts: LiveAttempt[]
  findings: LiveFinding[]
  context: { usedTokens: number | null; windowTokens: number | null }
  spend: { usd: number | null; unpricedMessages: boolean }
}

import {
  boundedStrings,
  countOf,
  indexOf,
  isRecord,
  MAX_ATTEMPTS,
  MAX_COVERAGE_GAPS,
  MAX_EVIDENCE,
  MAX_EVIDENCE_EVENTS,
  MAX_FINDINGS,
  MAX_PAGES,
  MAX_PAGE_EVENTS,
  MAX_TEXT,
  numberOrNull,
  PAGE_SIZE,
  readComparison,
  spendTextOf
} from './trajectory-inspector-data'

function readSummary(value: unknown): LiveSummary | null {
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value) as unknown
    } catch {
      return null
    }
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.totals)) {
    return null
  }
  const totals = parsed.totals
  const coverage = isRecord(parsed.coverage) ? parsed.coverage : {}
  const context = isRecord(parsed.context) ? parsed.context : {}
  const spend = isRecord(parsed.spend) ? parsed.spend : {}
  const attempts = Array.isArray(parsed.attempts)
    ? parsed.attempts.slice(0, MAX_ATTEMPTS).flatMap((item) => {
        if (!isRecord(item)) {
          return []
        }
        return [
          {
            label:
              typeof item.label === 'string' && item.label.length <= 128 ? item.label : 'request',
            calls: countOf(item.calls),
            failed: countOf(item.failed),
            succeeded: countOf(item.succeeded),
            unknown: countOf(item.unknown),
            lastMeaningfulChangeAt: numberOrNull(item.lastMeaningfulChangeAt)
          }
        ]
      })
    : []
  const findings = Array.isArray(parsed.findings)
    ? parsed.findings.slice(0, MAX_FINDINGS).flatMap((item) => {
        if (!isRecord(item)) {
          return []
        }
        return [
          {
            pattern: typeof item.pattern === 'string' ? item.pattern : 'finding',
            status: typeof item.status === 'string' ? item.status : 'open',
            confidence: typeof item.confidence === 'string' ? item.confidence : 'low',
            reason: typeof item.reason === 'string' ? item.reason : '',
            attempts: boundedStrings(item.attempts, MAX_EVIDENCE),
            evidence: boundedStrings(item.evidence, MAX_EVIDENCE),
            evidenceEvents: evidenceEventsOf(item.evidenceEvents, MAX_EVIDENCE_EVENTS),
            evidenceTotal: countOf(item.evidenceTotal),
            count: countOf(item.count)
          }
        ]
      })
    : []
  return {
    generation:
      typeof parsed.generation === 'string' &&
      parsed.generation !== '' &&
      parsed.generation.length > 128
        ? null
        : typeof parsed.generation === 'string' && parsed.generation !== ''
          ? parsed.generation
          : null,
    objective: indexOf(parsed.objective),
    totals: {
      calls: countOf(totals.calls),
      failed: countOf(totals.failed),
      recovered: countOf(totals.recovered),
      redundant: countOf(totals.redundant)
    },
    coverage: {
      complete: coverage.complete === true,
      gaps: boundedStrings(coverage.gaps, MAX_COVERAGE_GAPS),
      ending: typeof coverage.ending === 'string' ? coverage.ending : 'running'
    },
    attempts,
    findings,
    context: {
      usedTokens: numberOrNull(context.usedTokens),
      windowTokens: numberOrNull(context.windowTokens)
    },
    spend: {
      usd: numberOrNull(spend.usd),
      unpricedMessages: spend.unpricedMessages === true
    }
  }
}

const amount = (value: number | null): string => (value === null ? 'unknown' : String(value))

function evidenceEventsOf(value: unknown, max: number): LiveEvidenceEvent[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  return value.slice(0, max).flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id === '' || seen.has(entry.id)) {
      return []
    }
    seen.add(entry.id)
    return [
      {
        id: entry.id,
        actor: typeof entry.actor === 'string' ? entry.actor : 'unknown',
        kind: typeof entry.kind === 'string' ? entry.kind : 'event',
        outcome: typeof entry.outcome === 'string' ? entry.outcome : 'unknown',
        at: numberOrNull(entry.at),
        // Bounded token or null; an older host that never published one reads as unknown.
        attempt:
          typeof entry.attempt === 'string' &&
          entry.attempt !== '' &&
          entry.attempt.length <= MAX_TEXT
            ? entry.attempt
            : null,
        // A revision is only trusted from hosts that also publish inputFingerprint
        // separately; an older host put its input digest in revision, which is a
        // fingerprint, never a revision, so it reads as unknown here.
        revision:
          'inputFingerprint' in entry &&
          typeof entry.revision === 'string' &&
          entry.revision !== '' &&
          entry.revision.length <= MAX_TEXT
            ? entry.revision
            : null,
        inputFingerprint:
          typeof entry.inputFingerprint === 'string' &&
          entry.inputFingerprint !== '' &&
          entry.inputFingerprint.length <= MAX_TEXT
            ? entry.inputFingerprint
            : null
      }
    ]
  })
}

function readEvidencePages(value: unknown): LiveEvidencePage[] {
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      return []
    }
  }
  if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.pages)) {
    return []
  }
  return parsed.pages.slice(0, MAX_PAGES).flatMap((item) => {
    if (!isRecord(item)) {
      return []
    }
    return [
      {
        pattern: typeof item.pattern === 'string' ? item.pattern : 'finding',
        status: typeof item.status === 'string' ? item.status : 'open',
        attempts: boundedStrings(item.attempts, MAX_EVIDENCE),
        count: countOf(item.count),
        evidenceTotal: countOf(item.evidenceTotal),
        generation:
          typeof parsed.generation === 'string' &&
          parsed.generation !== '' &&
          parsed.generation.length > 128
            ? null
            : typeof parsed.generation === 'string' && parsed.generation !== ''
              ? parsed.generation
              : null,
        events: evidenceEventsOf(item.events, MAX_PAGE_EVENTS)
      }
    ]
  })
}

/** Compact summary and collapsible evidence for the host-published live trajectory summary. */
export function TrajectoryInspector() {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [compareKey, setCompareKey] = useState<string | null>(null)
  const [comparisonOpen, setComparisonOpen] = useState(false)
  const rows = useAgentData('trajectory:')
  const summaryRow = rows.find((row) => row.key === 'trajectory:summary')
  const summary = summaryRow ? readSummary(summaryRow.value) : null
  if (!summary) {
    return null
  }
  // A truncated page payload is dropped whole; the summary alone still renders.
  const pageRow = rows.find((row) => row.key === 'trajectory:evidence')
  const pages = pageRow && !pageRow.truncated ? readEvidencePages(pageRow.value) : []
  // The comparison projection binds to this summary only in the same proved objective window; a
  // revoked, superseded or foreign payload renders nothing and the panel stands alone.
  const comparisonRow = rows.find((row) => row.key === 'trajectory:comparison')
  const projection =
    comparisonRow && !comparisonRow.truncated ? readComparison(comparisonRow.value) : null
  const comparison =
    projection !== null &&
    projection.objective !== null &&
    summary.objective === projection.objective
      ? projection
      : null
  const { totals, coverage } = summary
  const spend = summary.spend.usd === null ? 'spend unknown' : `$${summary.spend.usd.toFixed(4)}`
  // Stable identity from the finding's own bounded fields: pattern plus first evidence alone
  // is not unique, status/attempts/evidence are. Identical duplicates take the next suffix.
  const keyOccurrences = new Map<string, number>()
  const findingKeys = summary.findings.map((finding) => {
    const base = `${finding.pattern}|${finding.status}|${finding.attempts.join(',')}|${finding.evidence.join(',')}|${finding.count}|${finding.evidenceTotal}`
    const occurrence = keyOccurrences.get(base) ?? 0
    keyOccurrences.set(base, occurrence + 1)
    return occurrence === 0 ? base : `${base}#${occurrence}`
  })
  // A page binds only to its own generation and only when its events start with this
  // finding's published evidence ids, so a stale sibling page left by a revoked or
  // superseded summary can never show under the wrong finding. Older hosts publish
  // neither generation; then the evidence-prefix check alone binds.
  const eventsFor = (finding: LiveFinding): LiveEvidenceEvent[] => {
    if (finding.evidence.length === 0) {
      return finding.evidenceEvents
    }
    const page = pages.find(
      (candidate) =>
        (summary.generation === null || candidate.generation === summary.generation) &&
        candidate.pattern === finding.pattern &&
        candidate.status === finding.status &&
        candidate.count === finding.count &&
        candidate.evidenceTotal === finding.evidenceTotal &&
        candidate.attempts.join(',') === finding.attempts.join(',') &&
        candidate.events.length >= finding.evidence.length &&
        finding.evidence.every((id, index) => candidate.events[index]?.id === id)
    )
    return page ? page.events : finding.evidenceEvents
  }
  const panelId = 'pi-bolt-trajectory-panel'
  return (
    <section className="pi-bolt-view-trajectory" aria-label="Trajectory">
      <button
        type="button"
        className="pi-bolt-view-trajectory-toggle"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((value) => !value)}
      >
        <span>
          {totals.failed} failed · {totals.recovered} recovered · {totals.redundant} redundant ·{' '}
          {spend}
          {summary.spend.unpricedMessages ? ' (lower bound)' : ''}
        </span>
        <span className="pi-bolt-view-trajectory-coverage">
          {coverage.complete
            ? 'coverage complete'
            : `coverage partial (${coverage.gaps.length} gaps)`}
        </span>
        <span aria-hidden="true">{open ? '▾' : '▸'}</span>
      </button>
      {open ? (
        <div id={panelId} className="pi-bolt-view-trajectory-panel">
          <p className="pi-bolt-view-trajectory-meta">
            Context {amount(summary.context.usedTokens)} of {amount(summary.context.windowTokens)}{' '}
            tokens · {coverage.ending} · {totals.calls} calls observed
          </p>
          {coverage.gaps.length > 0 ? (
            <p className="pi-bolt-view-trajectory-meta">
              Coverage gaps: {coverage.gaps.join(', ')}
            </p>
          ) : null}
          {summary.attempts.length > 0 ? (
            <ul className="pi-bolt-view-trajectory-list">
              {summary.attempts.map((attempt) => (
                <li key={attempt.label}>
                  {attempt.label}: {attempt.calls} calls, {attempt.failed} failed,{' '}
                  {attempt.succeeded} succeeded, {attempt.unknown} unknown
                  {attempt.lastMeaningfulChangeAt === null
                    ? '; no meaningful change known'
                    : `; last meaningful change at ${attempt.lastMeaningfulChangeAt}`}
                </li>
              ))}
            </ul>
          ) : null}
          {summary.findings.length > 0 ? (
            <ul className="pi-bolt-view-trajectory-list">
              {summary.findings.map((finding, findingIndex) => {
                const key = findingKeys[findingIndex] ?? `${finding.pattern}-${findingIndex}`
                const isExpanded = expanded === key
                const events = eventsFor(finding)
                const selectedPos =
                  events.length === 0 ? 0 : Math.min(selectedIndex, events.length - 1)
                const selected = events[selectedPos]
                const visible = events.slice(0, visibleCount)
                const otherIndex = compareKey ? findingKeys.indexOf(compareKey) : -1
                const other =
                  otherIndex >= 0 && otherIndex !== findingIndex
                    ? summary.findings[otherIndex]
                    : undefined
                const otherEvents = other ? eventsFor(other) : []
                const sharedAttempts = other
                  ? finding.attempts.filter((attempt) => other.attempts.includes(attempt))
                  : []
                const rightIds = new Set(otherEvents.map((entry) => entry.id))
                const sharedEvidence = events.filter((entry) => rightIds.has(entry.id)).length
                let divergence = 'no divergence in published evidence'
                if (other) {
                  const leftIds = events.map((entry) => entry.id)
                  const rightSeq = otherEvents.map((entry) => entry.id)
                  const steps = Math.max(leftIds.length, rightSeq.length)
                  for (let step = 0; step < steps; step += 1) {
                    if (leftIds[step] !== rightSeq[step]) {
                      divergence = `first divergence at step ${step + 1}: ${leftIds[step] ?? 'end'} vs ${rightSeq[step] ?? 'end'}`
                      break
                    }
                  }
                }
                const compareId = `pi-bolt-trajectory-compare-${findingIndex}`
                return (
                  <li key={key}>
                    <button
                      type="button"
                      className="pi-bolt-view-trajectory-finding"
                      aria-expanded={isExpanded}
                      onClick={() => {
                        setExpanded(isExpanded ? null : key)
                        setVisibleCount(PAGE_SIZE)
                        setSelectedIndex(0)
                        setCompareKey(null)
                      }}
                    >
                      {finding.pattern} ({finding.status}, {finding.confidence}) ×{finding.count}
                    </button>
                    {isExpanded ? (
                      <span className="pi-bolt-view-trajectory-detail">
                        {finding.reason || 'No detail recorded.'} Evidence:{' '}
                        {finding.evidence.length > 0 ? (
                          finding.evidence.map((entry) => <code key={entry}>{entry}</code>)
                        ) : (
                          <span>none recorded</span>
                        )}
                        {events.length > 0 ? (
                          <span className="pi-bolt-view-trajectory-events">
                            {visible.map((entry, index) => (
                              <button
                                key={entry.id}
                                type="button"
                                className="pi-bolt-view-trajectory-event"
                                aria-current={index === selectedPos ? 'true' : undefined}
                                onClick={() => setSelectedIndex(index)}
                              >
                                {entry.actor} · {entry.kind} · {entry.outcome}
                                {entry.at === null ? '' : ` · at ${entry.at}`}
                              </button>
                            ))}
                            <span>
                              Showing {visible.length} of {finding.evidenceTotal} evidence events.
                            </span>
                            {selected ? (
                              <span className="pi-bolt-view-trajectory-selected">
                                Selected call {selected.id}: {selected.actor} · {selected.kind} ·{' '}
                                {selected.outcome} · at {amount(selected.at)} · attempt{' '}
                                {selected.attempt ?? 'unknown'} · revision{' '}
                                {selected.revision ?? 'unknown'} · input fingerprint{' '}
                                {selected.inputFingerprint ?? 'unknown'}
                              </span>
                            ) : null}
                            <span className="pi-bolt-view-trajectory-pager">
                              <button
                                type="button"
                                disabled={selectedPos === 0}
                                onClick={() => setSelectedIndex(Math.max(0, selectedPos - 1))}
                              >
                                Previous call
                              </button>
                              <button
                                type="button"
                                disabled={selectedPos >= events.length - 1}
                                onClick={() => {
                                  const next = selectedPos + 1
                                  setSelectedIndex(next)
                                  if (next >= visibleCount) {
                                    setVisibleCount(next + 1)
                                  }
                                }}
                              >
                                Next call
                              </button>
                              {visible.length < events.length ? (
                                <button
                                  type="button"
                                  onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
                                >
                                  Show more evidence
                                </button>
                              ) : null}
                            </span>
                          </span>
                        ) : null}
                        {summary.findings.length > 1 ? (
                          <span className="pi-bolt-view-trajectory-compare">
                            <label htmlFor={compareId}>Compare with</label>{' '}
                            <select
                              id={compareId}
                              value={compareKey ?? ''}
                              onChange={(event) => setCompareKey(event.target.value || null)}
                            >
                              <option value="">Choose a finding</option>
                              {summary.findings.map((candidate, candidateIndex) =>
                                candidateIndex === findingIndex ? null : (
                                  <option
                                    key={findingKeys[candidateIndex]}
                                    value={findingKeys[candidateIndex]}
                                  >
                                    {candidate.pattern} (
                                    {candidate.attempts.join(', ') || 'no attempt'})
                                  </option>
                                )
                              )}
                            </select>
                            {other ? (
                              <span>
                                {' '}
                                Common attempts:{' '}
                                {sharedAttempts.length > 0 ? sharedAttempts.join(', ') : 'none'} ·
                                Common evidence: {sharedEvidence} · {divergence}. Based on published
                                evidence only.
                              </span>
                            ) : null}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="pi-bolt-view-trajectory-meta">No open findings.</p>
          )}

          {comparison ? (
            <span className="pi-bolt-view-trajectory-history">
              <button
                type="button"
                className="pi-bolt-view-trajectory-finding"
                aria-expanded={comparisonOpen}
                onClick={() => setComparisonOpen((value) => !value)}
              >
                Historical comparison (
                {comparison.kind === 'compare'
                  ? 'compare_runs'
                  : comparison.mode === 'recoveries'
                    ? 'find_recoveries'
                    : 'find_similar_runs'}
                )
              </button>
              {comparisonOpen ? (
                comparison.kind === 'compare' ? (
                  <span className="pi-bolt-view-trajectory-detail">
                    From your last compare_runs request. Opening this view sends nothing. Run{' '}
                    {comparison.left.run} attempt {comparison.left.attempt} vs run{' '}
                    {comparison.right.run} attempt {comparison.right.attempt}:{' '}
                    {comparison.commonSteps} common steps. First divergence at left{' '}
                    {comparison.firstDivergence.leftIndex ?? 'end'} (
                    {comparison.firstDivergence.leftKey ?? 'nothing'}) vs right{' '}
                    {comparison.firstDivergence.rightIndex ?? 'end'} (
                    {comparison.firstDivergence.rightKey ?? 'nothing'}). Shared prefix{' '}
                    {comparison.spend.sharedPrefixSteps} steps counted once. Combined spend:{' '}
                    {spendTextOf(comparison.spend.combined)}. Left only ({comparison.leftOnly.total}
                    ): {comparison.leftOnly.keys.join(', ') || 'none'}. Right only (
                    {comparison.rightOnly.total}): {comparison.rightOnly.keys.join(', ') || 'none'}.
                    Coverage gaps: {comparison.coverage.gaps.join(', ') || 'none'}; left{' '}
                    {comparison.coverage.leftGaps.join(', ') || 'none'}; right{' '}
                    {comparison.coverage.rightGaps.join(', ') || 'none'}.
                  </span>
                ) : (
                  <span className="pi-bolt-view-trajectory-detail">
                    From your last{' '}
                    {comparison.mode === 'recoveries' ? 'find_recoveries' : 'find_similar_runs'}{' '}
                    request. Opening this view sends nothing. Searched {comparison.searchedAttempts}{' '}
                    attempts ({comparison.eligibleAttempts} eligible, {comparison.dedupedAttempts}{' '}
                    duplicates folded).
                    {comparison.insufficientEvidence
                      ? ' No independently verified recovery matches; this is insufficient evidence, not proof none exists.'
                      : ''}
                    {comparison.matches.length > 0 ? (
                      <ul className="pi-bolt-view-trajectory-list">
                        {comparison.matches.map((match) => (
                          <li key={`${match.handle.run}:${match.handle.attempt}`}>
                            Run {match.handle.run} attempt {match.handle.attempt} (score{' '}
                            {match.score}, recovery: {match.recovery ?? 'none'}):{' '}
                            {match.explanations.join('; ') || 'no shared signals'}
                            {match.mismatches.length > 0
                              ? `; differs: ${match.mismatches.join('; ')}`
                              : ''}
                            . Spend: {spendTextOf(match.spend)}.
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </span>
                )
              ) : null}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}
