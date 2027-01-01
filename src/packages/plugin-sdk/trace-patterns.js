// Recurring trace patterns from sanitized trajectory events, derived the same way live or in
// replay. Pure and local: check and tool outcomes, usage charges, context evictions and recalls,
// compaction, user steering and launch origins only; never commands, output text, paths or
// reasoning. A gap makes a pattern unknown, never absent: absent requires every event of the
// attempt to be complete and dated, with nothing the pattern needed left unknown.

export const TRACE_PATTERNS_VERSION = 1
// Version 2 counts gathering more content after the signal as its own response, `research`.
export const TRACE_REPEATED_FAILURE = { id: 'trace-repeated-check-failure', version: 2 }
export const TRACE_ALTERNATING_FAILURES = { id: 'trace-alternating-check-failures', version: 2 }
export const TRACE_REPEATED_TOOL_FAILURE = { id: 'trace-repeated-tool-failure', version: 2 }
export const TRACE_EVICTION_RECOVERY = { id: 'trace-eviction-recovery', version: 1 }
export const TRACE_PATTERNS = [
  TRACE_REPEATED_FAILURE,
  TRACE_ALTERNATING_FAILURES,
  TRACE_REPEATED_TOOL_FAILURE,
  TRACE_EVICTION_RECOVERY
]

const isUnknown = (value) =>
  value !== null && typeof value === 'object' && typeof value.unknown === 'string'

const atOf = (event) => {
  if (isUnknown(event.observedAt)) {
    return null
  }
  const parsed = Date.parse(event.observedAt)
  return Number.isFinite(parsed) ? parsed : null
}

const byTime = (left, right) =>
  left.at - right.at ||
  (left.event.id < right.event.id ? -1 : left.event.id > right.event.id ? 1 : 0)

function keptDeliveries(events) {
  const kept = new Map()
  for (const event of events) {
    const held = kept.get(event.id)
    if (held === undefined || event.revision >= held.revision) {
      kept.set(event.id, event)
    }
  }
  return [...kept.values()]
}

function costTotals(timed) {
  let micros = 0
  let knownCount = 0
  let unknownCount = 0
  let currency = null
  let mixedCurrency = false
  let sawReported = false
  let sawEstimated = false
  let sawPartial = false
  const read = (entry) => {
    const { event } = entry
    if (event.type !== 'usage') {
      return
    }
    if (isUnknown(event.cost)) {
      unknownCount += 1
      return
    }
    const amount = Number(event.cost.micros)
    if (!Number.isSafeInteger(amount) || amount < 0) {
      unknownCount += 1
      return
    }
    if (currency === null) {
      currency = event.cost.currency
    } else if (currency !== event.cost.currency) {
      mixedCurrency = true
    }
    micros += amount
    knownCount += 1
    if (event.cost.quality === 'reported') {
      sawReported = true
    } else if (event.cost.quality === 'estimated') {
      sawEstimated = true
    } else {
      sawPartial = true
    }
  }
  for (const entry of timed) {
    read(entry)
  }
  const finish = (sum, count, unknown) => {
    if (mixedCurrency || count === 0) {
      return { micros: null, quality: 'unavailable' }
    }
    if (unknown > 0 || sawPartial) {
      return { micros: sum, quality: 'partial' }
    }
    if (sawEstimated) {
      return { micros: sum, quality: 'estimated' }
    }
    return { micros: sum, quality: sawReported ? 'reported' : 'unavailable' }
  }
  return {
    total: finish(micros, knownCount, unknownCount),
    after: (at) => costTotals(timed.filter((entry) => entry.at > at)).total
  }
}

function responseAfter(timed, launches, scopeAttempt, run, at, retryCheck, retryTool = null) {
  for (const entry of timed) {
    if (entry.at <= at) {
      continue
    }
    const { event } = entry
    if (event.type === 'compaction' && !isUnknown(event.outcome) && event.outcome === 'success') {
      return 'context-reset'
    }
    if (event.type === 'intervention' && event.action === 'steer') {
      return 'steered'
    }
    if (
      retryTool !== null &&
      event.type === 'tool' &&
      event.phase === 'ended' &&
      !isUnknown(event.name) &&
      event.name === retryTool
    ) {
      return 'retry'
    }
    if (
      event.type === 'tool' &&
      event.phase === 'ended' &&
      event.context !== undefined &&
      !isUnknown(event.context) &&
      Boolean(event.context.result) &&
      !isUnknown(event.context.result) &&
      typeof event.context.result.kind === 'string'
    ) {
      return 'research'
    }
    if (event.type === 'check') {
      return retryCheck !== null && event.check === retryCheck ? 'retry' : 'different-check'
    }
    if (event.type === 'settlement' && (event.target === 'attempt' || event.target === 'run')) {
      return null
    }
  }
  let token = null
  let earliest = Infinity
  for (const entry of launches) {
    const { event, at: launchAt } = entry
    if (event.type !== 'launch' || launchAt <= at || event.scope.attempt === scopeAttempt) {
      continue
    }
    const { origin } = event
    if (
      (origin.kind === 'retry' || origin.kind === 'reset' || origin.kind === 'fork') &&
      origin.parent.run === run &&
      origin.parent.attempt === scopeAttempt &&
      launchAt < earliest
    ) {
      earliest = launchAt
      token = origin.kind === 'reset' ? 'context-reset' : origin.kind
    }
  }
  return token
}

function repeatedFound(failures) {
  const byCheck = new Map()
  for (const failure of failures) {
    if (failure.event.type !== 'check') {
      continue
    }
    const held = byCheck.get(failure.event.check) ?? []
    held.push(failure)
    byCheck.set(failure.event.check, held)
  }
  let found = null
  for (const [check, list] of byCheck) {
    const second = list[1]
    if (second && (found === null || second.at < found.at)) {
      found = { at: second.at, retryCheck: check }
    }
  }
  return found
}

function alternatingFound(failures) {
  const sequence = failures.filter((entry) => entry.event.type === 'check')
  for (let k = 2; k < sequence.length; k += 1) {
    const kth = sequence[k]
    if (!kth || kth.event.type !== 'check') {
      continue
    }
    const kthCheck = kth.event.check
    for (let j = 1; j < k; j += 1) {
      const middle = sequence[j]
      if (!middle || middle.event.type !== 'check' || middle.event.check === kthCheck) {
        continue
      }
      const earlier = sequence
        .slice(0, j)
        .some((entry) => entry.event.type === 'check' && entry.event.check === kthCheck)
      if (earlier) {
        return { at: kth.at, retryCheck: kthCheck }
      }
    }
  }
  return null
}

function repeatedToolFound(entries) {
  const byTool = new Map()
  let tainted = false
  for (const entry of entries) {
    const { event } = entry
    if (event.type !== 'tool' || event.phase !== 'ended') {
      continue
    }
    if (isUnknown(event.outcome)) {
      tainted = true
      continue
    }
    if (event.outcome !== 'failure' || isUnknown(event.name)) {
      if (event.outcome === 'failure') {
        tainted = true
      }
      continue
    }
    const held = byTool.get(event.name) ?? []
    held.push(entry)
    byTool.set(event.name, held)
  }
  let found = null
  for (const [name, list] of byTool) {
    const second = list[1]
    if (second && (found === null || found.at > second.at)) {
      found = { at: second.at, retryTool: name, failureIds: list.map(({ event }) => event.id) }
    }
  }
  return { found, tainted }
}

const knownText = (value) =>
  isUnknown(value) || value === null || value === undefined ? null : value

/** Same-revision recoveries after eviction, on the same branch and with no source edit since. */
function evictionRecovery(entries) {
  const states = new Map()
  const edits = new Map()
  let tainted = false
  let found = null
  const stateOf = (output) => {
    const held = states.get(output)
    if (held) {
      return held
    }
    const created = {
      evicted: false,
      evictionIndex: -1,
      revisionAtEviction: null,
      branchAtEviction: null,
      lastRevision: null,
      recoveries: 0
    }
    states.set(output, created)
    return created
  }
  entries.forEach(({ event, at }, index) => {
    if (event.type === 'edit') {
      const file = knownText(event.file)
      if (file !== null) {
        edits.set(file, index)
      }
      return
    }
    const context = event.context
    if (context === undefined) {
      return
    }
    if (isUnknown(context)) {
      tainted = true
      return
    }
    const branch = knownText(event.scope.branch)
    if (context.request) {
      for (const output of context.request.evicted) {
        const state = stateOf(output)
        state.evicted = true
        state.evictionIndex = index
        state.revisionAtEviction = state.lastRevision
        state.branchAtEviction = branch
      }
    }
    if (!context.result) {
      return
    }
    const output = knownText(context.result.output)
    if (output === null) {
      tainted = true
      return
    }
    const state = stateOf(output)
    const revision = knownText(context.result.revision)
    const source = knownText(context.result.source)
    if (state.evicted) {
      const branchChanged =
        branch !== null && state.branchAtEviction !== null && branch !== state.branchAtEviction
      if (!branchChanged) {
        if (
          revision !== null &&
          state.revisionAtEviction !== null &&
          branch !== null &&
          state.branchAtEviction !== null &&
          source !== null
        ) {
          const changedSince = (edits.get(source) ?? -1) > state.evictionIndex
          if (revision === state.revisionAtEviction && !changedSince) {
            state.recoveries += 1
            if (state.recoveries >= 2 && (found === null || found.at > at)) {
              found = { at, noIntervention: true }
            }
          }
        } else {
          tainted = true
        }
      }
      state.evicted = false
    }
    state.lastRevision = revision
  })
  return { found, tainted }
}

function signalOf(pattern, found, isAbsent, timed, launches, attempt, run, costs, attemptEnd) {
  if (found === null) {
    return {
      pattern,
      presence: isAbsent ? 'absent' : 'unknown',
      actionableAt: null,
      costAfterMicros: null,
      timeAfterMs: null,
      intervention: null
    }
  }
  return {
    pattern,
    presence: 'present',
    actionableAt: found.at,
    costAfterMicros: costs.after(found.at).micros,
    timeAfterMs: Math.max(0, attemptEnd - found.at),
    intervention: found.noIntervention
      ? null
      : responseAfter(
          timed,
          launches,
          attempt,
          run,
          found.at,
          found.retryCheck ?? null,
          found.retryTool ?? null
        )
  }
}

/**
 * Facts for one attempt of one run, from the sanitized events already read for that session.
 * Null when the attempt has no dated event at all, so nothing about it can be claimed.
 */
export function deriveTraceAttemptFacts(events, attempt, run) {
  const own = keptDeliveries(events.filter((event) => event.scope.run === run))
  const timed = []
  let tainted = false
  for (const event of own) {
    if (event.coverage.status !== 'complete' && event.scope.attempt === attempt) {
      tainted = true
    }
    const at = atOf(event)
    if (at === null) {
      if (event.scope.attempt === attempt) {
        tainted = true
      }
      continue
    }
    if (event.type === 'check' && event.provenance.basis === 'inferred') {
      if (event.scope.attempt === attempt) {
        tainted = true
      }
      continue
    }
    timed.push({ event, at })
  }
  timed.sort(byTime)
  const launches = timed.filter((entry) => entry.event.type === 'launch')
  const sorted = timed.filter((entry) => entry.event.scope.attempt === attempt)
  if (sorted.length === 0) {
    return null
  }
  const startedAt = sorted[0].at
  const attemptEnd = Math.max(...sorted.map((entry) => entry.at))
  const checks = sorted.filter((entry) => entry.event.type === 'check')
  const failures = checks.filter(
    (entry) => entry.event.type === 'check' && entry.event.status === 'failed'
  )
  const lastCheck = checks.at(-1)
  const outcome =
    lastCheck && lastCheck.event.status === 'passed'
      ? { status: 'succeeded', at: lastCheck.at }
      : lastCheck && lastCheck.event.status === 'failed'
        ? { status: 'failed', at: lastCheck.at }
        : { status: 'unknown', at: null }
  const settlement = sorted.findLast(
    (entry) =>
      entry.event.type === 'settlement' &&
      (entry.event.target === 'attempt' || entry.event.target === 'run')
  )
  const endedAt = settlement ? settlement.at : outcome.at
  const costs = costTotals(sorted)
  const isComplete = !tainted && checks.length > 0
  const models = new Set()
  for (const entry of sorted) {
    if (
      (entry.event.type === 'launch' || entry.event.type === 'usage') &&
      !isUnknown(entry.event.model) &&
      typeof entry.event.model.id === 'string'
    ) {
      models.add(entry.event.model.id)
    }
  }
  const toolResult = repeatedToolFound(sorted)
  const evictionResult = evictionRecovery(sorted)
  return {
    signals: TRACE_PATTERNS.map((pattern) => {
      const result =
        pattern.id === TRACE_REPEATED_FAILURE.id
          ? { found: repeatedFound(failures), tainted: false }
          : pattern.id === TRACE_ALTERNATING_FAILURES.id
            ? { found: alternatingFound(failures), tainted: false }
            : pattern.id === TRACE_REPEATED_TOOL_FAILURE.id
              ? toolResult
              : evictionResult
      return signalOf(
        pattern,
        result.found,
        isComplete && !result.tainted,
        sorted,
        launches,
        attempt,
        run,
        costs,
        attemptEnd
      )
    }),
    failureIds: failures.map((entry) => entry.event.id),
    toolFailureIds: toolResult.found?.failureIds ?? [],
    outcome,
    startedAt,
    endedAt,
    durationMs: endedAt === null ? null : Math.max(0, endedAt - startedAt),
    model: models.size === 1 ? [...models][0] : null,
    modelAmbiguous: models.size > 1,
    cost: costs.total,
    isComplete
  }
}

/** The wire form of attempt facts: internal failure event ids never leave the host. */
export function traceAttemptFactsWire(facts) {
  const {
    signals,
    outcome,
    startedAt,
    endedAt,
    durationMs,
    model,
    modelAmbiguous,
    cost,
    isComplete
  } = facts
  return {
    signals,
    outcome,
    startedAt,
    endedAt,
    durationMs,
    model,
    modelAmbiguous,
    cost,
    isComplete
  }
}
