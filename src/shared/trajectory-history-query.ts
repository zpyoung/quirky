// Typed timeline, pattern and cohort questions over scoped attempt summaries (FAB-71).
// Every operation re-checks its allowlist and caps work; paging cursors bind scope and query.

import {
  isTrajectoryUnknown,
  type Known,
  type TrajectoryEvent,
  type TrajectoryOutcome
} from '../packages/plugin-sdk/trajectory'
import {
  keyText,
  publicName,
  refKey,
  scopedAttemptSummaries,
  trajectoryGate as gate,
  trajectoryUnavailable as unavailable
} from './trajectory-history'
import {
  TRAJECTORY_HISTORY_LIMITS,
  TRAJECTORY_HISTORY_VERSION,
  type TrajectoryAttemptRef,
  type TrajectoryAttemptSummary,
  type TrajectoryCohortAnswer,
  type TrajectoryCohortGroupBy,
  type TrajectoryHistoryAnswerOf,
  type TrajectoryHistoryScope,
  type TrajectoryHistoryStep,
  type TrajectoryPattern,
  type TrajectoryPatternAnswer,
  type TrajectoryPatternMatch,
  type TrajectoryTimelineQuery,
  type TrajectoryUnavailableReason
} from './trajectory-history-contract'

const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const stepEntryPattern =
  /^(launch|usage|tool|child|task|edit|check|compaction|intervention|settlement)(?::[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/
const sqlWords = /\b(select|insert|update|delete|drop|union|where|from|join)\b/i
const outcomes: readonly TrajectoryOutcome[] = [
  'success',
  'failure',
  'cancellation',
  'timeout',
  'interruption',
  'superseded'
]
const groupBys: readonly TrajectoryCohortGroupBy[] = [
  'tool',
  'attemptOutcome',
  'model',
  'actor',
  'stepType'
]

function pageLimit(limit: number | undefined): number {
  const parsed = Math.trunc(limit ?? 20)
  return Math.min(
    Math.max(Number.isFinite(parsed) ? parsed : 20, 1),
    TRAJECTORY_HISTORY_LIMITS.maxResults
  )
}

/** Binds a cursor to its scope and filters, so it can only continue the query that issued it. */
function queryFingerprint(scope: TrajectoryHistoryScope, query: TrajectoryTimelineQuery): string {
  const canon = JSON.stringify([
    scope.project,
    scope.host,
    query.run ?? null,
    query.attempt ?? null,
    query.since ?? null,
    query.until ?? null
  ])
  let hash = 0x811c9dc5
  for (let index = 0; index !== canon.length; index += 1) {
    hash ^= canon.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function encodeCursor(
  scope: TrajectoryHistoryScope,
  query: TrajectoryTimelineQuery,
  ref: TrajectoryAttemptSummary['ref']
): string {
  return `h1.${queryFingerprint(scope, query)}.${encodeURIComponent(refKey(ref))}`
}

/** The attempt to resume after, or undefined when the cursor names another scope or query. */
function cursorAfter(
  cursor: string | null | undefined,
  scope: TrajectoryHistoryScope,
  query: TrajectoryTimelineQuery
): string | null | undefined {
  if (cursor === null || cursor === undefined) {
    return null
  }
  const match = /^h1\.([0-9a-f]{8})\.(.+)$/.exec(cursor)
  if (!match || match[1] !== queryFingerprint(scope, query)) {
    return undefined
  }
  try {
    return decodeURIComponent(match[2] ?? '')
  } catch {
    return undefined
  }
}

/** The allowlist, checked before any matching: unknown keys and SQL-shaped text are refused. */
export function readTrajectoryPattern(
  value: unknown
): { pattern: TrajectoryPattern } | { reason: TrajectoryUnavailableReason; detail: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { reason: 'invalid_filter', detail: 'A pattern is an object of named filters.' }
  }
  // SAFETY: caller pattern is validated key by key below before use
  const record = value as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!['sequence', 'tool', 'outcome', 'hasFailure'].includes(key)) {
      return { reason: 'invalid_filter', detail: `Unknown filter ${key}.` }
    }
    const held = record[key]
    if (typeof held === 'string' && sqlWords.test(held)) {
      return { reason: 'invalid_filter', detail: 'Filters name steps; they are never queries.' }
    }
  }
  const pattern: TrajectoryPattern = {}
  if (record.sequence !== undefined) {
    if (
      !Array.isArray(record.sequence) ||
      record.sequence.length === 0 ||
      record.sequence.length > TRAJECTORY_HISTORY_LIMITS.maxSequenceLength ||
      !record.sequence.every(
        (entry) =>
          typeof entry === 'string' && stepEntryPattern.test(entry) && !sqlWords.test(entry)
      )
    ) {
      return { reason: 'invalid_filter', detail: 'A sequence names at most 8 ordered steps.' }
    }
    // SAFETY: every entry was validated as a step name above
    pattern.sequence = [...record.sequence] as string[]
  }
  if (record.tool !== undefined) {
    if (
      typeof record.tool !== 'string' ||
      !identifier.test(record.tool) ||
      record.tool.startsWith('fp:')
    ) {
      return { reason: 'invalid_filter', detail: 'A tool filter is one public tool name.' }
    }
    pattern.tool = record.tool
  }
  if (record.outcome !== undefined) {
    if (
      typeof record.outcome !== 'string' ||
      // SAFETY: outcome was just checked against the allowlist
      !outcomes.includes(record.outcome as TrajectoryOutcome)
    ) {
      return { reason: 'invalid_filter', detail: 'An outcome filter is one known outcome.' }
    }
    pattern.outcome = record.outcome as TrajectoryOutcome
  }
  if (record.hasFailure !== undefined) {
    if (typeof record.hasFailure !== 'boolean') {
      return { reason: 'invalid_filter', detail: 'hasFailure is true or false.' }
    }
    pattern.hasFailure = record.hasFailure
  }
  return { pattern }
}

function inRange(summary: TrajectoryAttemptSummary, query: TrajectoryTimelineQuery): boolean {
  if (query.run !== undefined && summary.ref.run !== query.run) {
    return false
  }
  if (query.attempt !== undefined && summary.ref.attempt !== query.attempt) {
    return false
  }
  if (
    (query.since !== undefined || query.until !== undefined) &&
    (isTrajectoryUnknown(summary.startedAt) || isTrajectoryUnknown(summary.endedAt))
  ) {
    return false
  }
  if (
    query.since !== undefined &&
    !isTrajectoryUnknown(summary.endedAt) &&
    summary.endedAt.localeCompare(query.since) === -1
  ) {
    return false
  }
  if (
    query.until !== undefined &&
    !isTrajectoryUnknown(summary.startedAt) &&
    summary.startedAt.localeCompare(query.until) === 1
  ) {
    return false
  }
  return true
}

/** Attempts paged by an opaque offset cursor over the scope's deterministic order. */
export function trajectoryTimeline(
  events: readonly TrajectoryEvent[],
  scope: TrajectoryHistoryScope,
  query: TrajectoryTimelineQuery = {}
): TrajectoryHistoryAnswerOf {
  const heldGate = gate(events, query.signal)
  if (heldGate) {
    return unavailable(heldGate.reason, heldGate.detail)
  }
  const after = cursorAfter(query.cursor, scope, query)
  if (after === undefined) {
    return unavailable('invalid_cursor', 'This cursor does not continue this timeline query.')
  }
  const { summaries, coverage } = scopedAttemptSummaries(events, scope)
  const filtered = summaries.filter((summary) => inRange(summary, query))
  if (query.signal?.aborted) {
    return unavailable('cancelled', 'The caller cancelled this query.')
  }
  let start = 0
  if (after !== null) {
    const at = filtered.findIndex((summary) => refKey(summary.ref) === after)
    if (at === -1) {
      return unavailable(
        'invalid_cursor',
        'This cursor names an attempt that is no longer in this query. Read again from the start.'
      )
    }
    start = at + 1
  }
  const limit = pageLimit(query.limit)
  const page = filtered.slice(start, start + limit)
  const last = page.at(-1)
  const more = filtered.length > start + page.length
  return {
    status: 'ok',
    value: {
      version: TRAJECTORY_HISTORY_VERSION,
      attempts: page,
      totalAttempts: filtered.length,
      cursor: more && last ? encodeCursor(scope, query, last.ref) : null,
      more,
      coverage
    }
  }
}

function stepMatches(entry: string, step: TrajectoryHistoryStep): boolean {
  return step.key === entry || (!entry.includes(':') && step.type === entry)
}

function sequenceMatches(
  summary: TrajectoryAttemptSummary,
  sequence: readonly string[]
): { matchedStepIndexes: number[]; matchedNodes: string[] } {
  const indexes: number[] = []
  let at = 0
  for (const entry of sequence) {
    let found = -1
    while (at !== summary.steps.length) {
      const step = summary.steps[at]
      at += 1
      if (step && stepMatches(entry, step)) {
        found = at - 1
        break
      }
    }
    if (found === -1) {
      return { matchedStepIndexes: [], matchedNodes: [] }
    }
    indexes.push(found)
  }
  const nodes = indexes.flatMap((index) => {
    const step = summary.steps[index]
    return step ? [step.nodeId] : []
  })
  return { matchedStepIndexes: indexes, matchedNodes: nodes }
}

function hasAnyFailure(summary: TrajectoryAttemptSummary): boolean {
  return summary.steps.some((step) => step.outcome === 'failure')
}

/**
 * Candidate steps first (the fixed allowlist), then refinement by outcome and failure: a sibling's
 * success never clears this attempt's own failure because matching is per attempt, never per run.
 */
export function trajectoryPatternSearch(
  events: readonly TrajectoryEvent[],
  scope: TrajectoryHistoryScope,
  patternValue: unknown,
  signal?: AbortSignal
): TrajectoryPatternAnswer {
  const heldGate = gate(events, signal)
  if (heldGate) {
    return unavailable(heldGate.reason, heldGate.detail)
  }
  const read = readTrajectoryPattern(patternValue)
  if (!('pattern' in read)) {
    return unavailable(read.reason, read.detail)
  }
  const { pattern } = read
  const { summaries, coverage } = scopedAttemptSummaries(events, scope)
  const matches: TrajectoryPatternMatch[] = []
  for (const summary of summaries) {
    if (signal?.aborted) {
      return unavailable('cancelled', 'The caller cancelled this query.')
    }
    const sequenceHit = pattern.sequence
      ? sequenceMatches(summary, pattern.sequence)
      : { matchedStepIndexes: [], matchedNodes: [] }
    if (pattern.sequence && sequenceHit.matchedNodes.length === 0) {
      continue
    }
    if (
      pattern.tool &&
      !summary.steps.some((step) => step.type === 'tool' && step.name === pattern.tool)
    ) {
      continue
    }
    if (pattern.outcome) {
      if (isTrajectoryUnknown(summary.outcome) || summary.outcome !== pattern.outcome) {
        continue
      }
    }
    if (pattern.hasFailure !== undefined && hasAnyFailure(summary) !== pattern.hasFailure) {
      continue
    }
    matches.push({
      ref: summary.ref,
      matchedStepIndexes: sequenceHit.matchedStepIndexes,
      matchedNodes: sequenceHit.matchedNodes
    })
    if (matches.length >= TRAJECTORY_HISTORY_LIMITS.maxResults) {
      break
    }
  }
  return {
    status: 'ok',
    value: {
      version: TRAJECTORY_HISTORY_VERSION,
      matches,
      scannedAttempts: summaries.length,
      eligibleAttempts: summaries.length,
      coverage
    }
  }
}

function groupKeyOf(
  groupBy: TrajectoryCohortGroupBy,
  summary: TrajectoryAttemptSummary,
  step: TrajectoryHistoryStep | null,
  event: TrajectoryEvent | null
): Known<string> {
  if (groupBy === 'tool') {
    return step ? step.name : { unknown: 'not_reported' }
  }
  if (groupBy === 'attemptOutcome') {
    return summary.outcome
  }
  if (groupBy === 'model') {
    if (!event || event.type !== 'usage') {
      return { unknown: 'not_reported' }
    }
    if (isTrajectoryUnknown(event.model)) {
      return event.model
    }
    const provider = publicName(event.model.provider)
    const id = publicName(event.model.id)
    return isTrajectoryUnknown(provider) || isTrajectoryUnknown(id)
      ? { unknown: 'not_public' }
      : `${provider}/${id}`
  }
  if (groupBy === 'actor') {
    return event ? event.actor.kind : { unknown: 'not_reported' }
  }
  return step ? step.type : { unknown: 'not_reported' }
}

function compareGroupKeys(left: Known<string>, right: Known<string>): number {
  const leftKnown = !isTrajectoryUnknown(left)
  const rightKnown = !isTrajectoryUnknown(right)
  if (leftKnown !== rightKnown) {
    return leftKnown ? -1 : 1
  }
  return keyText(left).localeCompare(keyText(right))
}

/** Counts with denominators. Unknowns stay their own group; they are never folded into zero. */
export function trajectoryCohortCounts(
  events: readonly TrajectoryEvent[],
  scope: TrajectoryHistoryScope,
  groupByValue: string,
  signal?: AbortSignal
): TrajectoryCohortAnswer {
  const heldGate = gate(events, signal)
  if (heldGate) {
    return unavailable(heldGate.reason, heldGate.detail)
  }
  // SAFETY: groupBy was just checked against the allowlist
  if (!groupBys.includes(groupByValue as TrajectoryCohortGroupBy)) {
    return unavailable('invalid_filter', 'A cohort groups by one allowlisted dimension.')
  }
  const groupBy = groupByValue as TrajectoryCohortGroupBy
  const { summaries, eventsById, coverage } = scopedAttemptSummaries(events, scope)
  const groups = new Map<
    string,
    { key: Known<string>; attempts: Set<string>; calls: number; failures: number }
  >()
  const add = (key: Known<string>, ref: TrajectoryAttemptRef, calls: number, failures: number) => {
    const id = JSON.stringify(key)
    const group = groups.get(id) ?? { key, attempts: new Set<string>(), calls: 0, failures: 0 }
    group.attempts.add(refKey(ref))
    group.calls += calls
    group.failures += failures
    groups.set(id, group)
  }
  const eventOfStep = (step: TrajectoryHistoryStep): TrajectoryEvent | null => {
    for (const id of step.events) {
      const event = eventsById.get(id)
      if (event) {
        return event
      }
    }
    return null
  }
  for (const summary of summaries) {
    if (signal?.aborted) {
      return unavailable('cancelled', 'The caller cancelled this query.')
    }
    if (groupBy === 'attemptOutcome') {
      add(
        groupKeyOf(groupBy, summary, null, null),
        summary.ref,
        summary.stepsTotal,
        hasAnyFailure(summary) ? 1 : 0
      )
      continue
    }
    if (groupBy === 'actor') {
      for (const step of summary.steps) {
        const event = eventOfStep(step)
        if (event) {
          add(groupKeyOf(groupBy, summary, null, event), summary.ref, 1, 0)
        }
      }
      continue
    }
    for (const step of summary.steps) {
      if (groupBy === 'tool' && step.type !== 'tool') {
        continue
      }
      if (groupBy === 'model' && step.type !== 'usage') {
        continue
      }
      add(
        groupKeyOf(groupBy, summary, step, eventOfStep(step)),
        summary.ref,
        1,
        step.outcome === 'failure' ? 1 : 0
      )
    }
  }
  const rows = [...groups.values()]
    .map((group) => ({
      key: group.key,
      attempts: group.attempts.size,
      calls: group.calls,
      failures: group.failures
    }))
    .sort((left, right) => compareGroupKeys(left.key, right.key))
  return {
    status: 'ok',
    value: {
      version: TRAJECTORY_HISTORY_VERSION,
      groupBy,
      groups: rows,
      totalAttempts: summaries.length,
      totalCalls: rows.reduce((sum, row) => sum + row.calls, 0),
      coverage
    }
  }
}
