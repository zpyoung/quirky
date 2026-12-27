// One deterministic pattern library for stalled work. Pure and local: the same sanitized events
// give the same findings live or in replay, with no database, model call or steering. Events carry
// digests and counts only, never commands, output, paths or reasoning.
import { DIGEST, TOKEN, hasExactKeys, matches } from './wire-values.js'

export const PROGRESS_MATCHER_VERSION = 1
export const PROGRESS_PATTERNS = [
  'identical-failure-retry',
  'unchanged-read',
  'alternation',
  'spend-without-gain',
  'overlapping-delegation',
  'regression'
]
export const PROGRESS_MATCHER_THRESHOLDS = {
  identicalFailures: 3,
  unchangedReads: 3,
  alternationRuns: 3
}

const KINDS = ['read', 'command', 'check', 'edit', 'delegate', 'investigation', 'wait', 'gap']
const ACTORS = ['agent', 'child', 'host', 'user', 'reviewer']
const OUTCOMES = ['succeeded', 'failed', 'unknown']
const CHECK_DELTAS = ['improved', 'unchanged', 'worse', 'unknown']
const INTENTS = ['review', 'implementation']
const PHASES = ['start', 'complete']
const EVENT_KEYS = [
  'id',
  'kind',
  'scope',
  'actor',
  'at',
  'attempt',
  'input',
  'command',
  'approach',
  'outcome',
  'errorSignature',
  'materialChange',
  'checkDelta',
  'costUsd',
  'intent',
  'phase'
]
const ENDINGS = ['running', 'complete', 'incomplete']
const MAX_RUNS = 256
const MAX_IDS = 64
const MAX_SUPPRESSED = 128
const MATERIAL_KINDS = ['command', 'check', 'edit']

const isAmount = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const nullable = (value, valid) => value === null || valid(value)

export function isProgressMatchEvent(value) {
  return (
    hasExactKeys(value, EVENT_KEYS) &&
    matches(value.id, TOKEN) &&
    KINDS.includes(value.kind) &&
    matches(value.scope, TOKEN) &&
    ACTORS.includes(value.actor) &&
    nullable(value.at, isAmount) &&
    nullable(value.attempt, (attempt) => matches(attempt, TOKEN)) &&
    nullable(value.input, (input) => matches(input, TOKEN)) &&
    nullable(value.command, (command) => matches(command, DIGEST)) &&
    nullable(value.approach, (approach) => matches(approach, DIGEST)) &&
    OUTCOMES.includes(value.outcome) &&
    nullable(value.errorSignature, (signature) => matches(signature, DIGEST)) &&
    (value.errorSignature === null || value.outcome === 'failed') &&
    nullable(value.materialChange, (change) => typeof change === 'boolean') &&
    CHECK_DELTAS.includes(value.checkDelta) &&
    nullable(value.costUsd, isAmount) &&
    nullable(value.intent, (intent) => INTENTS.includes(intent)) &&
    (value.kind === 'delegate' ? PHASES.includes(value.phase) : value.phase === null)
  )
}

function readOptions(options) {
  if (options === undefined) {
    return {
      ending: 'running',
      coverage: 'all-actions',
      maxUnverifiedUsd: null,
      maxUnverifiedMs: null
    }
  }
  const valid =
    typeof options === 'object' &&
    options !== null &&
    !Array.isArray(options) &&
    Object.keys(options).every((key) =>
      ['ending', 'coverage', 'maxUnverifiedUsd', 'maxUnverifiedMs'].includes(key)
    ) &&
    (options.ending === undefined || ENDINGS.includes(options.ending)) &&
    (options.coverage === undefined ||
      options.coverage === 'all-actions' ||
      options.coverage === 'checks-only') &&
    (options.maxUnverifiedUsd === undefined || nullable(options.maxUnverifiedUsd, isAmount)) &&
    (options.maxUnverifiedMs === undefined || nullable(options.maxUnverifiedMs, isAmount))
  return valid
    ? {
        ending: options.ending ?? 'running',
        coverage: options.coverage ?? 'all-actions',
        maxUnverifiedUsd: options.maxUnverifiedUsd ?? null,
        maxUnverifiedMs: options.maxUnverifiedMs ?? null
      }
    : null
}

const keyOf = (...parts) => JSON.stringify(parts)
const lowered = (confidence) => (confidence === 'high' ? 'medium' : 'low')
const unique = (values) => [...new Set(values)]

function pushId(ids, id) {
  if (!ids.includes(id) && ids.length < MAX_IDS) {
    ids.push(id)
  }
}

function pushAttempt(attempts, attempt) {
  if (attempt !== null && !attempts.includes(attempt) && attempts.length < MAX_IDS) {
    attempts.push(attempt)
  }
}

export function createProgressObserver(options) {
  const opts = readOptions(options) ?? readOptions(undefined)
  const gaps = new Set()
  if (opts.coverage === 'checks-only') {
    gaps.add('checks-only')
  }

  let sequence = -1
  let malformed = 0
  const findings = []
  const suppressed = []
  const identical = new Map()
  const unchanged = new Map()
  const approaches = new Map()
  const spends = new Map()
  const delegates = new Map()
  const regressions = new Map()

  const snapshot = (finding) => ({
    ...finding,
    evidence: [...finding.evidence],
    attempts: [...finding.attempts],
    missingEvidence: [...finding.missingEvidence],
    resolution: finding.resolution
      ? { ...finding.resolution, eventIds: [...finding.resolution.eventIds] }
      : null
  })
  const create = (pattern, event, confidence, reason, missing) => {
    const finding = {
      version: PROGRESS_MATCHER_VERSION,
      pattern,
      scope: event.scope,
      actor: event.actor,
      status: 'open',
      reason,
      confidence,
      evidence: [event.id],
      attempts: event.attempt ? [event.attempt] : [],
      missingEvidence: unique(missing),
      count: 1,
      firstIndex: sequence,
      lastIndex: sequence,
      resolution: null
    }
    findings.push(finding)
    return finding
  }
  const touch = (finding, event) => {
    pushId(finding.evidence, event.id)
    if (event.attempt && !finding.attempts.includes(event.attempt)) {
      finding.attempts.push(event.attempt)
    }
    finding.count += 1
    finding.lastIndex = sequence
    return snapshot(finding)
  }
  const recover = (finding, kind, event, changed) => {
    if (finding.status !== 'open') {
      return
    }

    finding.status = 'recovered'
    finding.resolution = { kind, eventIds: [event.id] }
    finding.lastIndex = sequence
    changed.push(snapshot(finding))
  }
  const suppressRun = (pattern, reason, ids) => {
    if (ids.length < 2) {
      return
    }

    suppressed.push({ pattern, reason, eventIds: ids.slice(0, MAX_IDS) })
    if (suppressed.length > MAX_SUPPRESSED) {
      suppressed.shift()
    }
  }
  const evict = (map, key, value) => {
    if (!map.has(key) && map.size >= MAX_RUNS) {
      map.delete(map.keys().next().value)
      gaps.add('state-evicted')
    }
    map.set(key, value)
  }
  const clearScopeRuns = (scope, reason) => {
    for (const [key, run] of identical) {
      if (run.scope === scope) {
        suppressRun('identical-failure-retry', reason, run.ids)
        identical.delete(key)
      }
    }
    for (const [key, run] of unchanged) {
      if (run.scope === scope) {
        suppressRun('unchanged-read', reason, run.ids)
        unchanged.delete(key)
      }
    }
  }

  const onIdentical = (event, changed) => {
    if (event.input === null) {
      gaps.add('input-missing')
      return
    }
    if (event.command === null) {
      gaps.add('command-missing')
      return
    }
    const key = keyOf(event.scope, event.actor, event.input, event.command)
    let run = identical.get(key)
    if (
      run &&
      run.signature !== null &&
      event.errorSignature !== null &&
      run.signature !== event.errorSignature
    ) {
      suppressRun('identical-failure-retry', 'failure-changed', run.ids)
      identical.delete(key)
      run = undefined
    }
    if (!run) {
      run = {
        scope: event.scope,
        ids: [],
        attempts: [],
        count: 0,
        signature: event.errorSignature,
        sigMissing: false,
        hadChange: false,
        firstIndex: sequence,
        finding: null
      }
      evict(identical, key, run)
    }
    if (run.signature === null && event.errorSignature !== null) {
      run.signature = event.errorSignature
    }
    if (event.errorSignature === null) {
      run.sigMissing = true
    }

    if (event.materialChange === true) {
      run.hadChange = true
    }

    pushId(run.ids, event.id)
    pushAttempt(run.attempts, event.attempt)
    run.count += 1
    if (run.count === PROGRESS_MATCHER_THRESHOLDS.identicalFailures) {
      const missing = run.sigMissing ? ['error-signature'] : []
      const confidence = run.sigMissing || run.hadChange ? 'medium' : 'high'
      run.finding = create(
        'identical-failure-retry',
        event,
        confidence,
        'identical_failure',
        missing
      )
      run.finding.evidence = [...run.ids]
      run.finding.attempts = [...run.attempts]
      run.finding.count = run.count
      run.finding.firstIndex = run.firstIndex
      changed.push(snapshot(run.finding))
    } else if (run.count > PROGRESS_MATCHER_THRESHOLDS.identicalFailures && run.finding) {
      changed.push(touch(run.finding, event))
    }
  }

  const onUnchanged = (event, changed) => {
    if (event.materialChange === null) {
      gaps.add('change-missing')
      return
    }
    if (event.input === null) {
      gaps.add('input-missing')
      return
    }
    if (event.command === null) {
      gaps.add('command-missing')
      return
    }
    const key = keyOf(event.scope, event.actor, event.input, event.command)
    let run = unchanged.get(key)
    if (!run) {
      run = {
        scope: event.scope,
        ids: [],
        attempts: [],
        count: 0,
        firstIndex: sequence,
        finding: null
      }
      evict(unchanged, key, run)
    }
    pushId(run.ids, event.id)
    pushAttempt(run.attempts, event.attempt)
    run.count += 1
    if (run.count === PROGRESS_MATCHER_THRESHOLDS.unchangedReads) {
      run.finding = create('unchanged-read', event, 'high', 'unchanged_read', [])
      run.finding.evidence = [...run.ids]
      run.finding.attempts = [...run.attempts]
      run.finding.count = run.count
      run.finding.firstIndex = run.firstIndex
      changed.push(snapshot(run.finding))
    } else if (run.count > PROGRESS_MATCHER_THRESHOLDS.unchangedReads && run.finding) {
      changed.push(touch(run.finding, event))
    }
  }

  const recoverScope = (event, changed, patterns, kind = 'gain') => {
    for (const finding of findings) {
      if (finding.scope !== event.scope || finding.status !== 'open') {
        continue
      }

      if (!patterns.includes(finding.pattern)) {
        continue
      }

      recover(finding, kind, event, changed)
    }
  }

  const onAlternation = (event, changed) => {
    if (event.approach === null) {
      gaps.add('approach-missing')
      return
    }
    const key = keyOf(event.scope, event.actor)
    let runs = approaches.get(key)
    if (!runs) {
      runs = []
      evict(approaches, key, runs)
    }
    const last = runs.at(-1)
    if (last?.approach === event.approach) {
      pushId(last.ids, event.id)
      pushAttempt(last.attempts, event.attempt)
      if (last.finding) {
        changed.push(touch(last.finding, event))
      }

      return
    }
    runs.push({
      approach: event.approach,
      ids: [event.id],
      attempts: event.attempt ? [event.attempt] : [],
      finding: null,
      checkUnknown: event.checkDelta === 'unknown'
    })
    if (runs.length > 8) {
      runs.shift()
    }

    if (runs.length >= 3) {
      const [a, b, c] = runs.slice(-3)
      if (a.approach === c.approach && a.approach !== b.approach) {
        const twice = runs.length >= 4 && runs.at(-4).approach === b.approach
        const unknown = [a, b, c].every((run) => run.checkUnknown)
        if (unknown) {
          gaps.add('check-delta-missing')
        }

        const confidence = twice ? 'high' : unknown ? 'low' : 'medium'
        const finding = create(
          'alternation',
          event,
          confidence,
          'alternating_approaches',
          unknown ? ['check-delta'] : []
        )
        finding.evidence = unique([...a.ids, ...b.ids, ...c.ids]).slice(0, MAX_IDS)
        finding.attempts = unique([...a.attempts, ...b.attempts, ...c.attempts]).slice(0, MAX_IDS)
        finding.count = finding.evidence.length
        c.finding = finding
        a.finding = finding
        changed.push(snapshot(finding))
      }
    }
  }

  const onSpend = (event, changed) => {
    const key = keyOf(event.scope, event.actor)
    let win = spends.get(key)
    if (!win) {
      win = {
        scope: event.scope,
        ids: [],
        attempts: [],
        usd: 0,
        usdMissing: false,
        checkKnown: false,
        firstAt: event.at,
        finding: null
      }
      evict(spends, key, win)
    }
    pushId(win.ids, event.id)
    pushAttempt(win.attempts, event.attempt)
    // Latest evidence wins: one old known event must not qualify later unknown evidence.
    win.checkKnown = event.checkDelta !== 'unknown'
    if (event.costUsd === null) {
      win.usdMissing = true
      if (opts.maxUnverifiedUsd !== null) {
        gaps.add('cost-missing')
      }
    } else {
      win.usd += event.costUsd
    }
    if (event.at === null && opts.maxUnverifiedMs !== null) {
      gaps.add('timestamps-missing')
    }

    if (win.finding) {
      if (win.usdMissing || !win.checkKnown) {
        win.finding.missingEvidence = unique([
          ...win.finding.missingEvidence,
          ...(win.usdMissing ? ['cost'] : []),
          ...(win.checkKnown ? [] : ['check-delta'])
        ])
      }
      changed.push(touch(win.finding, event))
      return
    }
    const usdHit =
      opts.maxUnverifiedUsd !== null && !win.usdMissing && win.usd >= opts.maxUnverifiedUsd
    const msHit =
      opts.maxUnverifiedMs !== null &&
      win.firstAt !== null &&
      event.at !== null &&
      event.at - win.firstAt >= opts.maxUnverifiedMs
    if ((usdHit || msHit) && win.ids.length >= 2) {
      const missing = [
        ...(win.usdMissing ? ['cost'] : []),
        ...(win.checkKnown ? [] : ['check-delta'])
      ]
      win.finding = create(
        'spend-without-gain',
        event,
        win.usdMissing || !win.checkKnown ? 'low' : 'medium',
        'spend_without_gain',
        missing
      )
      win.finding.evidence = [...win.ids]
      win.finding.attempts = [...win.attempts]
      win.finding.count = win.ids.length
      changed.push(snapshot(win.finding))
    }
  }

  const onDelegate = (event, changed) => {
    const key = keyOf(event.scope, event.actor, event.input ?? '')
    let open = delegates.get(key)
    if (!open) {
      open = new Map()
      evict(delegates, key, open)
    }
    if (event.phase === 'complete') {
      const started = open.get(event.command ?? '')
      if (started) {
        open.delete(event.command ?? '')
        if (started.finding?.status === 'open' && open.size <= 1) {
          recover(started.finding, 'delegates-completed', event, changed)
        }
      }
      return
    }
    if (event.command !== null && open.has(event.command)) {
      return
    }

    const others = [...open.values()]
    const overlap = others.find((entry) => entry.intent !== 'review')
    const isReview = event.intent === 'review'
    if (!isReview && overlap) {
      const finding = create(
        'overlapping-delegation',
        event,
        'medium',
        'overlapping_delegation',
        []
      )
      finding.evidence = unique([overlap.startId, event.id])
      finding.attempts = unique(
        [overlap.attempt, event.attempt].filter((attempt) => attempt !== null)
      ).slice(0, MAX_IDS)
      finding.count = 2
      for (const entry of open.values()) {
        entry.finding = finding
      }

      changed.push(snapshot(finding))
    } else if (others.length > 0) {
      suppressRun(
        'overlapping-delegation',
        isReview || overlap?.intent === 'review' ? 'independent-review' : 'overlapping_delegation',
        [others[0].startId, event.id]
      )
    }
    evict(open, event.command ?? event.id, {
      startId: event.id,
      intent: event.intent,
      attempt: event.attempt,
      finding: null
    })
  }

  const onRegression = (event, changed) => {
    const key = event.scope
    let state = regressions.get(key)
    if (!state) {
      state = { gainId: null, gainAttempt: null, worseIds: [], worseAttempts: [], finding: null }
      evict(regressions, key, state)
    }
    if (event.checkDelta === 'improved') {
      state.gainId = event.id
      state.gainAttempt = event.attempt
      state.worseIds = []
      state.worseAttempts = []
      state.finding = null
      return
    }
    if (event.checkDelta !== 'worse' || state.gainId === null) {
      return
    }

    state.worseIds.push(event.id)
    pushAttempt(state.worseAttempts, event.attempt)
    if (!state.finding) {
      state.finding = create('regression', event, 'medium', 'regression_after_gain', [])
      state.finding.evidence = unique([state.gainId, ...state.worseIds]).slice(0, MAX_IDS)
      state.finding.attempts = unique([
        ...(state.gainAttempt === null ? [] : [state.gainAttempt]),
        ...state.worseAttempts
      ]).slice(0, MAX_IDS)
      state.finding.count = state.finding.evidence.length
      changed.push(snapshot(state.finding))
    } else {
      changed.push(touch(state.finding, event))
    }
  }

  const orderedFindings = (ending) =>
    findings
      .slice()
      .sort((a, b) => a.firstIndex - b.firstIndex || a.pattern.localeCompare(b.pattern))
      .map((finding) => {
        const copy = snapshot(finding)
        if (ending === 'incomplete') {
          copy.confidence = lowered(copy.confidence)
        }

        return copy
      })

  const observe = (event) => {
    const changed = []
    sequence += 1
    if (!isProgressMatchEvent(event)) {
      malformed += 1
      gaps.add('malformed-event')
      identical.clear()
      unchanged.clear()
      approaches.clear()
      return changed
    }
    if (event.kind === 'gap') {
      gaps.add('gap-event')
      for (const run of identical.values()) {
        suppressRun('identical-failure-retry', 'events-missing', run.ids)
      }
      for (const run of unchanged.values()) {
        suppressRun('unchanged-read', 'events-missing', run.ids)
      }

      identical.clear()
      unchanged.clear()
      approaches.clear()
      spends.clear()
      return changed
    }
    if (event.kind === 'wait') {
      clearScopeRuns(event.scope, 'external-wait')
      // A known external delay is not unverified spend: the spend window restarts after it.
      for (const [key, win] of spends) {
        if (win.scope === event.scope) {
          spends.delete(key)
        }
      }
      return changed
    }
    const improved = event.checkDelta === 'improved'
    if (improved) {
      recoverScope(event, changed, [
        'alternation',
        'spend-without-gain',
        'regression',
        'unchanged-read'
      ])
      clearScopeRuns(event.scope, 'gain')
      // A verified gain counts for the objective whoever observed it: every actor's
      // spend window and approach runs in this scope restart, not only the observer's.
      for (const key of approaches.keys()) {
        if (JSON.parse(key)[0] === event.scope) {
          approaches.delete(key)
        }
      }
      for (const [key, win] of spends) {
        if (win.scope === event.scope) {
          spends.delete(key)
        }
      }
    }
    const countableFailure =
      event.outcome === 'failed' && (event.kind === 'command' || event.kind === 'check')
    if (
      event.materialChange === true &&
      MATERIAL_KINDS.includes(event.kind) &&
      !improved &&
      !countableFailure
    ) {
      clearScopeRuns(event.scope, 'source-changed')
      for (const finding of findings) {
        if (
          finding.pattern === 'unchanged-read' &&
          finding.scope === event.scope &&
          finding.status === 'open'
        ) {
          recover(finding, 'source-changed', event, changed)
        }
      }
    }
    if (event.kind === 'delegate') {
      onDelegate(event, changed)
    } else {
      onSpend(event, changed)
      onRegression(event, changed)
      if (event.kind === 'read') {
        if (event.outcome === 'succeeded' && event.materialChange === false) {
          onUnchanged(event, changed)
        }
      } else if (
        event.outcome === 'failed' &&
        (event.kind === 'command' || event.kind === 'check')
      ) {
        onIdentical(event, changed)
      }
      if (
        event.materialChange === true &&
        event.approach !== null &&
        MATERIAL_KINDS.includes(event.kind)
      ) {
        onAlternation(event, changed)
      } else if (event.materialChange === true && MATERIAL_KINDS.includes(event.kind)) {
        gaps.add('approach-missing')
      }
      if (event.outcome === 'succeeded' && event.input !== null && event.command !== null) {
        const run = identical.get(keyOf(event.scope, event.actor, event.input, event.command))
        if (run?.finding) {
          recover(run.finding, 'relevant-success', event, changed)
        }

        for (const key of identical.keys()) {
          const [scope, , input, command] = JSON.parse(key)
          const candidate = identical.get(key)
          if (scope === event.scope && input === event.input && command === event.command) {
            if (candidate.finding) {
              recover(candidate.finding, 'relevant-success', event, changed)
            }

            suppressRun('identical-failure-retry', 'relevant-success', candidate.ids)
            identical.delete(key)
          }
        }
        if (run) {
          identical.delete(keyOf(event.scope, event.actor, event.input, event.command))
        }
      }
    }
    return changed
  }

  const result = (ending = opts.ending) => {
    const allGaps = new Set(gaps)
    if (ending === 'incomplete') {
      allGaps.add('incomplete-suffix')
    }

    return {
      version: PROGRESS_MATCHER_VERSION,
      findings: orderedFindings(ending),
      suppressed: suppressed.map((entry) => ({ ...entry, eventIds: [...entry.eventIds] })),
      coverage: {
        complete: allGaps.size === 0 && malformed === 0,
        gaps: [...allGaps].sort(),
        malformed,
        ending
      }
    }
  }

  return {
    observe,
    result,
    findings: () => orderedFindings(opts.ending),
    reset: () => {
      sequence = -1
      malformed = 0
      findings.length = 0
      suppressed.length = 0
      gaps.clear()
      if (opts.coverage === 'checks-only') {
        gaps.add('checks-only')
      }

      identical.clear()
      unchanged.clear()
      approaches.clear()
      spends.clear()
      delegates.clear()
      regressions.clear()
    }
  }
}

export function matchProgressEvents(events, options) {
  const observer = createProgressObserver(options)
  if (!Array.isArray(events)) {
    return observer.result()
  }

  for (const event of events) {
    observer.observe(event)
  }

  return observer.result()
}

export function scoreProgressMatcher(cases, options) {
  let truePositives = 0,
    falsePositives = 0,
    falseNegatives = 0,
    totalFindings = 0,
    totalEvents = 0
  const failures = []
  for (const testCase of cases ?? []) {
    const result = matchProgressEvents(testCase.events ?? [], {
      ...options,
      ending: testCase.ending ?? options?.ending
    })
    totalEvents += (testCase.events ?? []).length
    totalFindings += result.findings.length
    const predicted = unique(result.findings.map((finding) => finding.pattern))
    const expected = unique(testCase.expect ?? [])
    const missing = expected.filter((pattern) => !predicted.includes(pattern))
    const unexpected = predicted.filter((pattern) => !expected.includes(pattern))
    truePositives += expected.length - missing.length
    falseNegatives += missing.length
    falsePositives += unexpected.length
    if (missing.length > 0 || unexpected.length > 0) {
      failures.push({ name: testCase.name, missing, unexpected })
    }
  }
  const precision =
    truePositives + falsePositives === 0 ? 1 : truePositives / (truePositives + falsePositives)
  const recall =
    truePositives + falseNegatives === 0 ? 1 : truePositives / (truePositives + falseNegatives)
  return {
    cases: (cases ?? []).length,
    truePositives,
    falsePositives,
    falseNegatives,
    precision,
    recall,
    overhead: { events: totalEvents, findings: totalFindings },
    failures
  }
}
