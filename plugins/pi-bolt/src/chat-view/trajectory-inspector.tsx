// The live trajectory inspector (FAB-69): a compact strip plus collapsible panel over the
// host-published trajectory summary. It draws only bounded agent-data; evidence paging stays
// host-side. With no summary (observation off, older host, paired client) it renders nothing
// and the concise status strip remains the fallback.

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

type LiveFinding = {
  pattern: string
  status: string
  confidence: string
  reason: string
  attempts: string[]
  evidence: string[]
  evidenceEvents: {
    id: string
    actor: string
    kind: string
    outcome: string
    at: number | null
  }[]
  evidenceTotal: number
  count: number
}

type LiveSummary = {
  totals: { calls: number; failed: number; recovered: number; redundant: number }
  coverage: { complete: boolean; gaps: string[]; ending: string }
  attempts: LiveAttempt[]
  findings: LiveFinding[]
  context: { usedTokens: number | null; windowTokens: number | null }
  spend: { usd: number | null; unpricedMessages: boolean }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const numberOrNull = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const countOf = (value: unknown): number => {
  const parsed = numberOrNull(value)
  return parsed === null ? 0 : Math.max(0, Math.trunc(parsed))
}

const stringList = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((item): item is string => typeof item === 'string'))]
    : []

// Mirrors the host summary bounds, so a stale or oversized payload renders bounded too.
const MAX_ATTEMPTS = 16
const MAX_FINDINGS = 16
const MAX_EVIDENCE = 8
const MAX_EVIDENCE_EVENTS = 6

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
    ? parsed.attempts.flatMap((item) => {
        if (!isRecord(item)) {
          return []
        }
        return [
          {
            label: typeof item.label === 'string' ? item.label : 'request',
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
    ? parsed.findings.flatMap((item) => {
        if (!isRecord(item)) {
          return []
        }
        return [
          {
            pattern: typeof item.pattern === 'string' ? item.pattern : 'finding',
            status: typeof item.status === 'string' ? item.status : 'open',
            confidence: typeof item.confidence === 'string' ? item.confidence : 'low',
            reason: typeof item.reason === 'string' ? item.reason : '',
            attempts: stringList(item.attempts),
            evidence: stringList(item.evidence).slice(0, MAX_EVIDENCE),
            evidenceEvents: evidenceEventsOf(item.evidenceEvents),
            evidenceTotal: countOf(item.evidenceTotal),
            count: countOf(item.count)
          }
        ]
      })
    : []
  return {
    totals: {
      calls: countOf(totals.calls),
      failed: countOf(totals.failed),
      recovered: countOf(totals.recovered),
      redundant: countOf(totals.redundant)
    },
    coverage: {
      complete: coverage.complete === true,
      gaps: stringList(coverage.gaps),
      ending: typeof coverage.ending === 'string' ? coverage.ending : 'running'
    },
    attempts: attempts.slice(0, MAX_ATTEMPTS),
    findings: findings.slice(0, MAX_FINDINGS),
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

function evidenceEventsOf(value: unknown): LiveFinding['evidenceEvents'] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  return value
    .flatMap((entry) => {
      if (
        !isRecord(entry) ||
        typeof entry.id !== 'string' ||
        entry.id === '' ||
        seen.has(entry.id)
      ) {
        return []
      }
      seen.add(entry.id)
      return [
        {
          id: entry.id,
          actor: typeof entry.actor === 'string' ? entry.actor : 'unknown',
          kind: typeof entry.kind === 'string' ? entry.kind : 'event',
          outcome: typeof entry.outcome === 'string' ? entry.outcome : 'unknown',
          at: numberOrNull(entry.at)
        }
      ]
    })
    .slice(0, MAX_EVIDENCE_EVENTS)
}

/** Compact summary and collapsible evidence for the host-published live trajectory summary. */
export function TrajectoryInspector() {
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const rows = useAgentData('trajectory:')
  const summaryRow = rows.find((row) => row.key === 'trajectory:summary')
  const summary = summaryRow ? readSummary(summaryRow.value) : null
  if (!summary) {
    return null
  }
  const { totals, coverage } = summary
  const spend = summary.spend.usd === null ? 'spend unknown' : `$${summary.spend.usd.toFixed(4)}`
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
              {summary.findings.map((finding, index) => {
                // Pattern plus first evidence is not unique (two attempts can share both);
                // attempts, status and row keep the selected warning on its own call.
                const key = `${index}:${finding.pattern}:${finding.status}:${finding.attempts.join(',')}:${finding.evidence.join(',')}`
                const isExpanded = expanded === key
                return (
                  <li key={key}>
                    <button
                      type="button"
                      className="pi-bolt-view-trajectory-finding"
                      aria-expanded={isExpanded}
                      onClick={() => setExpanded(isExpanded ? null : key)}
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
                        {finding.evidenceEvents.length > 0 ? (
                          <span className="pi-bolt-view-trajectory-events">
                            {finding.evidenceEvents.map((entry) => (
                              <span key={entry.id}>
                                {entry.actor} · {entry.kind} · {entry.outcome}
                                {entry.at === null ? '' : ` · at ${entry.at}`}
                              </span>
                            ))}
                            <span>
                              Showing {finding.evidenceEvents.length} of {finding.evidenceTotal}{' '}
                              evidence events.
                            </span>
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
        </div>
      ) : null}
    </section>
  )
}
