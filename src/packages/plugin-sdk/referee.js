import { ALLOWANCE_LIMITS, blockingLimit, isAllowance } from './handoff-allowance.js'
import { DIGEST, TOKEN, hasExactKeys, isName, matches } from './wire-values.js'

export const REFEREE_VERSION = 1
/** Raise when the rules below give different advice for the same input. */
export const REFEREE_POLICY_REVISION = 1
export const REFEREE_ATTEMPT_LIMIT = 64
export const REFEREE_ADVICE_LIFETIME_MS = 10 * 60_000
export const REFEREE_LONGEST_WAIT_MS = 60 * 60_000
export const REFEREE_DEFAULT_POLICY = { minConfidence: 0.6, cooldown: 2 }
export const REFEREE_ACTIONS = [
  'continue',
  'reset',
  'pivot',
  'rotate',
  'backtrack',
  'explore',
  'wait',
  'escalate',
  'terminate'
]

/** Actions that spend more of the allowance on a changed course, so they need a gap between them. */
const INTERVENTIONS = ['reset', 'pivot', 'rotate', 'backtrack', 'explore']
const EXPERIMENT_ACTIONS = ['continue', 'reset']
const PROGRESS = ['gain', 'small-gain', 'none', 'worse', 'unknown']
const ATTEMPTS_TO_EXPLORE = 3
const REPEATS_TO_STALL = 2
const SIGNAL_PATTERNS = [
  'identical-failure-retry',
  'unchanged-read',
  'alternation',
  'spend-without-gain',
  'overlapping-delegation',
  'regression'
]
const SIGNAL_CONFIDENCE = { high: 0.9, medium: 0.7, low: 0.4 }
const SIGNAL_REASONS = {
  'identical-failure-retry': 'approach_repeated',
  'unchanged-read': 'approach_repeated',
  alternation: 'alternating_approaches',
  'spend-without-gain': 'gains_too_small',
  'overlapping-delegation': 'approach_repeated',
  regression: 'approach_repeated'
}
/** A matcher signal counts as verified evidence only past every one of these bars. */
const VERIFIED_MIN_CONFIDENCE = 0.6
const VERIFIED_MIN_COUNT = 3

/** SHA-256 round constants derived from the roots of the first primes, so no table is trusted. */
function primeList(count) {
  const primes = []
  for (let candidate = 2; primes.length < count; candidate += 1) {
    if (primes.every((prime) => prime * prime > candidate || candidate % prime !== 0)) {
      primes.push(candidate)
    }
  }
  return primes
}

function integerSquareRoot(value) {
  let root = value
  let next = (root + value / root) / 2n
  while (next < root) {
    root = next
    next = (root + value / root) / 2n
  }
  return root
}

function integerCubeRoot(value) {
  let root = value
  let next = (2n * root + value / (root * root)) / 3n
  while (next < root) {
    root = next
    next = (2n * root + value / (root * root)) / 3n
  }
  return root
}

let sha256Constants = null
function sha256ConstantsOf() {
  if (sha256Constants === null) {
    const primes = primeList(64)
    sha256Constants = {
      initial: primes
        .slice(0, 8)
        .map((prime) => Number(integerSquareRoot(BigInt(prime) << 64n) & 0xffffffffn)),
      round: primes.map((prime) => Number(integerCubeRoot(BigInt(prime) << 96n) & 0xffffffffn))
    }
  }
  return sha256Constants
}

const rotateRight = (value, bits) => (value >>> bits) | (value << (32 - bits))

/** SHA-256 of `text` as hex, computed locally so the SDK needs no platform crypto. */
function sha256Hex(text) {
  const { initial, round } = sha256ConstantsOf()
  const bytes = new TextEncoder().encode(text)
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const message = new Uint8Array(paddedLength)
  message.set(bytes)
  message[bytes.length] = 0x80
  const view = new DataView(message.buffer)
  view.setUint32(paddedLength - 4, (bytes.length * 8) >>> 0)
  view.setUint32(paddedLength - 8, Math.floor(bytes.length / 2 ** 29))
  const state = [...initial]
  const words = new Uint32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      words[index] = view.getUint32(offset + index * 4)
    }
    for (let index = 16; index < 64; index += 1) {
      const s0 =
        rotateRight(words[index - 15], 7) ^
        rotateRight(words[index - 15], 18) ^
        (words[index - 15] >>> 3)
      const s1 =
        rotateRight(words[index - 2], 17) ^
        rotateRight(words[index - 2], 19) ^
        (words[index - 2] >>> 10)
      words[index] = (words[index - 16] + s0 + words[index - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = state
    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choice = (e & f) ^ (~e & g)
      const temp1 = (h + sum1 + choice + round[index] + words[index]) >>> 0
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sum0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    state[0] = (state[0] + a) >>> 0
    state[1] = (state[1] + b) >>> 0
    state[2] = (state[2] + c) >>> 0
    state[3] = (state[3] + d) >>> 0
    state[4] = (state[4] + e) >>> 0
    state[5] = (state[5] + f) >>> 0
    state[6] = (state[6] + g) >>> 0
    state[7] = (state[7] + h) >>> 0
  }
  return state.map((word) => word.toString(16).padStart(8, '0')).join('')
}

/**
 * The one scope a signal may carry for an input: a bounded digest of the length-prefixed
 * subject/objective tuple, so separator characters cannot confuse identities and
 * production-length subjects and objectives still fit the wire token.
 */
export function refereeSignalScope(subject, objective) {
  return sha256Hex(`${subject.length}:${subject}:${objective.length}:${objective}`)
}

const isToken = (value) => matches(value, TOKEN)
const isCount = (value) => Number.isInteger(value) && value >= 0
const isAmount = (value) => Number.isFinite(value) && value >= 0
const nullable = (value, valid) => value === null || valid(value)
const isListOf = (value, valid) =>
  Array.isArray(value) && value.length <= REFEREE_ATTEMPT_LIMIT && value.every(valid)

function isBasis(value) {
  return (
    hasExactKeys(value, ['subject', 'objective', 'attempt']) &&
    isToken(value.subject) &&
    isToken(value.objective) &&
    nullable(value.attempt, isToken)
  )
}

function isTally(value) {
  return (
    hasExactKeys(value, ['passed', 'total']) &&
    isCount(value.passed) &&
    isCount(value.total) &&
    value.passed <= value.total
  )
}

function isSignal(value) {
  return (
    hasExactKeys(value, [
      'version',
      'pattern',
      'scope',
      'status',
      'confidence',
      'evidence',
      'attempts',
      'count'
    ]) &&
    value.version === 1 &&
    SIGNAL_PATTERNS.includes(value.pattern) &&
    isToken(value.scope) &&
    (value.status === 'open' || value.status === 'recovered') &&
    isAmount(value.confidence) &&
    value.confidence <= 1 &&
    isListOf(value.evidence, isToken) &&
    value.evidence.length > 0 &&
    new Set(value.evidence).size === value.evidence.length &&
    isListOf(value.attempts, isToken) &&
    new Set(value.attempts).size === value.attempts.length &&
    isCount(value.count)
  )
}

function isAttempt(value) {
  return (
    hasExactKeys(value, [
      'attempt',
      'input',
      'changed',
      'approach',
      'progress',
      'failure',
      'checks',
      'checkpoint'
    ]) &&
    isToken(value.attempt) &&
    nullable(value.input, isName) &&
    nullable(value.changed, (changed) => typeof changed === 'boolean') &&
    nullable(value.approach, isToken) &&
    PROGRESS.includes(value.progress) &&
    nullable(value.failure, (failure) => matches(failure, DIGEST)) &&
    nullable(value.checks, isTally) &&
    nullable(value.checkpoint, isToken)
  )
}

/** Every key is named here, so a transcript, a hidden answer or a label can't travel with one. */
const INPUT_KEYS = [
  'version',
  'at',
  'subject',
  'objective',
  'attempts',
  'approaches',
  'interventions',
  'restorable',
  'waiting',
  'remaining',
  'elapsedMs',
  'allowance'
]

export function isProgressInput(value) {
  if (
    (!hasExactKeys(value, INPUT_KEYS) && !hasExactKeys(value, [...INPUT_KEYS, 'signals'])) ||
    value.version !== REFEREE_VERSION ||
    !isAmount(value.at) ||
    !isToken(value.subject) ||
    !isToken(value.objective) ||
    !isListOf(value.attempts, isAttempt)
  ) {
    return false
  }
  const names = new Set(value.attempts.map(({ attempt }) => attempt))
  const boundScope =
    isToken(value.subject) && isToken(value.objective)
      ? refereeSignalScope(value.subject, value.objective)
      : null
  const about = (entry, key, valid) =>
    hasExactKeys(entry, ['attempt', key]) && isToken(entry.attempt) && valid(entry[key])
  return (
    names.size === value.attempts.length &&
    nullable(value.approaches, (list) =>
      isListOf(list, (entry) => about(entry, 'approach', isToken))
    ) &&
    (value.signals === undefined ||
      (isListOf(value.signals, isSignal) &&
        value.signals.every(
          (signal) =>
            signal.scope === boundScope && signal.attempts.every((attempt) => names.has(attempt))
        ))) &&
    isListOf(value.interventions, (entry) =>
      about(entry, 'action', (action) => INTERVENTIONS.includes(action))
    ) &&
    nullable(value.restorable, isToken) &&
    nullable(
      value.waiting,
      (waiting) =>
        hasExactKeys(waiting, ['on', 'until']) &&
        isToken(waiting.on) &&
        nullable(waiting.until, isAmount)
    ) &&
    nullable(value.remaining, isTally) &&
    nullable(value.elapsedMs, isAmount) &&
    isAllowance(value.allowance)
  )
}

export function isRefereeRecommendation(value) {
  return (
    hasExactKeys(value, [
      'version',
      'basis',
      'action',
      'reason',
      'evidence',
      'confidence',
      'checkpoint',
      'wake',
      'issuedAt',
      'expiresAt'
    ]) &&
    value.version === REFEREE_VERSION &&
    isBasis(value.basis) &&
    REFEREE_ACTIONS.includes(value.action) &&
    isToken(value.reason) &&
    isListOf(value.evidence, isToken) &&
    isAmount(value.confidence) &&
    value.confidence <= 1 &&
    nullable(value.checkpoint, isToken) &&
    nullable(
      value.wake,
      (wake) => hasExactKeys(wake, ['on', 'at']) && isToken(wake.on) && nullable(wake.at, isAmount)
    ) &&
    isAmount(value.issuedAt) &&
    isAmount(value.expiresAt)
  )
}

/** Check output without what differs between two runs of the same failure. Digest it as `failure`. */
export function comparableFailure(output) {
  return (
    output
      .replace(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d)?(?:\.\d+)?Z?/g, '<time>')
      .replace(/\b\d\d:\d\d:\d\d(?:\.\d+)?\b/g, '<time>')
      .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|sec|seconds|m|min|minutes)\b/g, '<duration>')
      .replace(/\b0x[0-9a-f]+\b/gi, '<address>')
      // `"failed":4` is a result, so a lone number counts as a line or port only after a file or host
      .replace(/:\d+:\d+\b/g, ':<line>')
      .replace(/(\.\w+|\blocalhost):\d+\b/g, '$1:<line>')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

function basisOf({ subject, objective, attempts }) {
  return { subject, objective, attempt: attempts.at(-1)?.attempt ?? null }
}

function spentLimit(allowance) {
  const name = ALLOWANCE_LIMITS.find((entry) => {
    const { limit, spent } = allowance[entry]
    return limit !== null && spent !== null && spent >= limit
  })
  return name ?? null
}

/** The attempts since the last real gain, each with the earlier one it repeats. */
function repeatedWork(attempts, approachOf) {
  const bothNamed = (a, b) => approachOf(a) !== null && approachOf(b) !== null
  return attempts.map((entry, index) => {
    const earlier = attempts
      .slice(0, index)
      .findLast(
        (other) =>
          other.progress !== 'unknown' &&
          other.failure === entry.failure &&
          (bothNamed(entry, other)
            ? approachOf(entry) === approachOf(other)
            : entry.failure !== null)
      )
    const idle = entry.changed === false
    return {
      entry,
      earlier: earlier ?? null,
      repeats: entry.progress !== 'unknown' && (idle || earlier !== undefined),
      proven: idle || (earlier !== undefined && bothNamed(entry, earlier))
    }
  })
}

function judge(input) {
  const { attempts, waiting, remaining } = input
  const last = attempts.at(-1)
  const latest = last ? [last] : []
  const advise = (action, reason, cited, confidence, rest = {}) => ({
    action,
    reason,
    evidence: [...new Set(cited.map(({ attempt }) => attempt))],
    confidence,
    checkpoint: null,
    wake: null,
    ...rest
  })
  if (waiting) {
    const wake = { on: waiting.on, at: waiting.until }
    return advise('wait', 'external_wait', latest, 1, { wake })
  }
  if (spentLimit(input.allowance)) {
    return advise('terminate', 'allowance_spent', latest, 1)
  }
  if (remaining && remaining.total > 0 && remaining.passed === remaining.total) {
    return advise('continue', 'acceptance_undecided', latest, 0.5)
  }
  if (!last || last.progress === 'unknown') {
    return advise('continue', 'insufficient_data', latest, 0.3)
  }
  if (last.progress === 'gain') {
    return advise('continue', 'making_gains', latest, 0.9)
  }

  const recorded = new Map(input.approaches?.map(({ attempt, approach }) => [attempt, approach]))
  const approachOf = ({ attempt, approach }) => recorded.get(attempt) ?? approach
  const gainedAt = attempts.findLastIndex(({ progress }) => progress === 'gain')
  const measured = attempts.filter(({ progress }) => progress !== 'unknown')
  const explored = gainedAt === -1 ? measured.slice(0, ATTEMPTS_TO_EXPLORE) : [attempts[gainedAt]]
  const since = attempts.slice(gainedAt + 1)
  const placeOf = (name) => since.findIndex(({ attempt }) => attempt === name)
  const tried = input.interventions.filter(({ attempt }) => placeOf(attempt) !== -1)
  const judged = repeatedWork(since, approachOf)
  const changedCourseAt = Math.max(-1, ...tried.map(({ attempt }) => placeOf(attempt)))
  const run = judged.slice(changedCourseAt + 1)
  const repeated = run.slice(run.findLastIndex(({ repeats }) => !repeats) + 1)

  if (gainedAt === -1 && explored.length < ATTEMPTS_TO_EXPLORE) {
    return advise('continue', 'still_exploring', explored, 0.5)
  }
  // Only evidence from the current window counts: from the latest gain on and after the last
  // change of course. Older, spanning or duplicated signals are stale, however strong.
  const indexOf = new Map(attempts.map(({ attempt }, index) => [attempt, index]))
  const cursor = Math.max(gainedAt, gainedAt + 1 + changedCourseAt)
  const expectedScope = refereeSignalScope(input.subject, input.objective)
  const verified = [...(input.signals ?? [])]
    .sort((a, b) => b.confidence - a.confidence || b.count - a.count)
    .find(
      (signal) =>
        signal.scope === expectedScope &&
        signal.status === 'open' &&
        signal.confidence >= VERIFIED_MIN_CONFIDENCE &&
        signal.count >= VERIFIED_MIN_COUNT &&
        signal.attempts.length >= 2 &&
        signal.attempts.every(
          (attempt) => indexOf.has(attempt) && indexOf.get(attempt) >= cursor
        ) &&
        new Set(signal.attempts.filter((attempt) => indexOf.get(attempt) > cursor)).size >= 2
    )
  // Tool-level matcher evidence can verify a stall the attempt-level repeat check cannot see.
  if (verified && REPEATS_TO_STALL > repeated.length) {
    const cited = attempts.filter(({ attempt }) => verified.attempts.includes(attempt))
    const confidence = Math.min(1, Math.max(verified.confidence, VERIFIED_MIN_CONFIDENCE))
    if (verified.pattern === 'regression' && input.restorable && last.progress === 'worse') {
      return advise('backtrack', 'worse_than_checkpoint', cited, confidence, {
        checkpoint: input.restorable
      })
    }
    const reason = SIGNAL_REASONS[verified.pattern] ?? 'approach_repeated'
    const courses = input.approaches
      ? [...(verified.pattern === 'alternation' ? ['explore'] : []), 'reset', 'pivot', 'rotate']
      : ['reset']
    const next = courses.find((course) => !tried.some(({ action }) => action === course))
    return next
      ? advise(next, reason, cited, confidence)
      : advise('escalate', reason, cited, confidence)
  }
  if (repeated.length < REPEATS_TO_STALL) {
    if (repeated.length > 0) {
      return advise('continue', 'repeated_once', latest, 0.5)
    }
    const approach = approachOf(last)
    const isNew = approach !== null && !since.slice(0, -1).some((o) => approachOf(o) === approach)
    return advise('continue', isNew ? 'novel_work' : 'results_changing', latest, 0.7)
  }

  const cited = [
    ...explored,
    ...repeated.flatMap(({ entry, earlier }) => (earlier ? [earlier, entry] : [entry]))
  ]
  const confidence = repeated.every(({ proven }) => proven) ? 0.9 : 0.6
  const approaches = new Set(repeated.flatMap(({ entry }) => approachOf(entry) ?? []))
  const alternating = approaches.size > 1
  if (
    input.restorable &&
    (repeated.every(({ entry }) => entry.progress === 'worse') ||
      (verified?.pattern === 'regression' && last.progress === 'worse'))
  ) {
    return advise('backtrack', 'worse_than_checkpoint', cited, confidence, {
      checkpoint: input.restorable
    })
  }
  const reason = alternating
    ? 'alternating_approaches'
    : repeated.some(({ entry }) => entry.progress === 'small-gain')
      ? 'gains_too_small'
      : 'approach_repeated'
  // Only recorded approaches say what was tried, so without them a new course can't be named.
  const courses = input.approaches
    ? [...(alternating ? ['explore'] : []), 'reset', 'pivot', 'rotate']
    : ['reset']
  const next = courses.find((course) => !tried.some(({ action }) => action === course))
  return next
    ? advise(next, reason, cited, confidence)
    : advise('escalate', 'no_gain_after_reset', cited, confidence)
}

/**
 * Says whether an attempt's approach is still productive, never whether its goal is met. Pure: the
 * same input gives the same advice, and it starts, stops and stores nothing. Null for an input that
 * isn't valid.
 */
export function assessProgress(input) {
  return isProgressInput(input)
    ? {
        version: REFEREE_VERSION,
        basis: basisOf(input),
        ...judge(input),
        issuedAt: input.at,
        expiresAt: input.at + REFEREE_ADVICE_LIFETIME_MS
      }
    : null
}

function remainingUsd({ limit, spent }) {
  return limit === null ? Infinity : spent === null ? 0 : Math.max(0, limit - spent)
}

/**
 * Gets one recommendation: the rules above, or `provider` within its time and cost bounds. A
 * provider that fails, is late or answers something else gives a `problem` and no advice.
 */
export async function consultReferee({ input, provider = null, bounds, now = Date.now }) {
  if (!provider) {
    const recommendation = assessProgress(input)
    return {
      source: 'rules',
      recommendation,
      problem: recommendation ? null : 'malformed_input',
      cost: { ms: 0, usd: 0 }
    }
  }
  const failed = (problem, cost) => ({ source: 'provider', recommendation: null, problem, cost })
  if (!isProgressInput(input)) {
    return failed('malformed_input', { ms: 0, usd: 0 })
  }
  const maxUsd = Math.min(bounds.costUsd, remainingUsd(input.allowance.costUsd))
  if (spentLimit(input.allowance) || maxUsd <= 0) {
    return failed('allowance_spent', { ms: 0, usd: 0 })
  }
  const startedAt = now()
  const cancel = new AbortController()
  let timer
  const late = new Promise((resolve) => {
    timer = setTimeout(() => {
      cancel.abort()
      resolve('late')
    }, bounds.timeMs)
  })
  const answer = await Promise.race([
    (async () => provider({ input, maxUsd, signal: cancel.signal }))().catch(() => null),
    late
  ])
  clearTimeout(timer)
  const ms = Math.max(0, now() - startedAt)
  if (answer === 'late') {
    return failed('provider_late', { ms, usd: null })
  }
  const usd = isAmount(answer?.costUsd) ? answer.costUsd : null
  if (!answer) {
    return failed('provider_unavailable', { ms, usd })
  }
  if (usd === null || usd > maxUsd) {
    return failed(usd === null ? 'cost_unknown' : 'cost_over_limit', { ms, usd })
  }
  return isRefereeRecommendation(answer.recommendation)
    ? {
        source: 'provider',
        recommendation: answer.recommendation,
        problem: null,
        cost: { ms, usd }
      }
    : failed('malformed_recommendation', { ms, usd })
}

/** Why this engine may not act on the advice, or null when it may. */
function vetoOf(recommendation, { input, policy, host }) {
  const veto = (reason, subject = null) => ({ reason, subject })
  if (!isRefereeRecommendation(recommendation)) {
    return veto('malformed_recommendation')
  }
  const { action, basis, checkpoint, confidence, evidence, wake } = recommendation
  const current = basisOf(input)
  const moved = Object.keys(current).find((key) => basis[key] !== current[key])
  if (moved) {
    return veto('stale_recommendation', moved)
  }
  if (host.now >= recommendation.expiresAt || host.now < recommendation.issuedAt) {
    return veto('expired_recommendation')
  }
  if (!host.owned) {
    return veto('not_owner')
  }
  if (host.holds.length > 0) {
    return veto(host.holds[0])
  }
  const known = new Set(input.attempts.map(({ attempt }) => attempt))
  const unknown = evidence.find((attempt) => !known.has(attempt))
  if (unknown) {
    return veto('evidence_unknown', unknown)
  }
  if (policy.mode === 'experiment' && !EXPERIMENT_ACTIONS.includes(action)) {
    return veto('not_in_experiment', action)
  }
  if (!host.supported.includes(action)) {
    return veto('unsupported_action', action)
  }
  if (action === 'backtrack' && (checkpoint === null || checkpoint !== input.restorable)) {
    return veto('checkpoint_not_restorable', checkpoint)
  }
  if (action === 'wait' && !wake) {
    return veto('wait_without_condition')
  }
  if (confidence < policy.minConfidence) {
    return veto('low_confidence')
  }
  if (INTERVENTIONS.includes(action)) {
    const { attempts, interventions } = input
    const previous = attempts.findLastIndex(({ attempt }) =>
      interventions.some((entry) => entry.attempt === attempt)
    )
    if (previous !== -1 && attempts.length - 1 - previous < policy.cooldown) {
      return veto('cooling_down')
    }
    const blocked = blockingLimit(input.allowance)
    if (blocked) {
      return veto(blocked.reason, blocked.name)
    }
  }
  return policy.mode === 'advise' ? veto('advisory_only') : null
}

/**
 * The owning engine's answer to one consultation, as the record it must save before acting. With a
 * veto `effective` is null, and the engine goes on by its own rules and limits. No action here
 * means accepted: only the engine's own checks can complete anything.
 */
export function decideReferee({ consultation, input, policy, host }) {
  const { recommendation, problem, source, cost } = consultation
  const veto = problem
    ? { reason: problem, subject: null }
    : vetoOf(recommendation, { input, policy, host })
  const latest = host.now + REFEREE_LONGEST_WAIT_MS
  return {
    version: REFEREE_VERSION,
    policyRevision: REFEREE_POLICY_REVISION,
    at: host.now,
    basis: basisOf(input),
    mode: policy.mode,
    source,
    recommendation,
    veto,
    effective: veto
      ? null
      : {
          action: recommendation.action,
          checkpoint: recommendation.checkpoint,
          wake: recommendation.wake && {
            on: recommendation.wake.on,
            at: Math.min(recommendation.wake.at ?? latest, latest)
          }
        },
    cost,
    outcome: null
  }
}

/** Adds how the next attempt went, once. The advice and what was done about it stay as they were. */
export function settleRefereeOutcome(record, input) {
  const { attempt } = record.basis
  const at = input.attempts.findIndex((entry) => entry.attempt === attempt)
  const next = at === -1 && attempt !== null ? undefined : input.attempts[at + 1]
  return record.outcome === null && next
    ? { ...record, outcome: { attempt: next.attempt, progress: next.progress } }
    : record
}

/** The earlier advice that changed the course of the work, in the form an input takes. */
export function refereeInterventions(records) {
  return records
    .flatMap(({ basis, effective }) =>
      effective && basis.attempt !== null && INTERVENTIONS.includes(effective.action)
        ? [{ attempt: basis.attempt, action: effective.action }]
        : []
    )
    .slice(-REFEREE_ATTEMPT_LIMIT)
}

/**
 * The signals an input may carry for matcher `findings`: versions this referee reads, open ones
 * included as they are and recovered ones kept only as history, attempts narrowed to the input's
 * own. Anything else is dropped, never approximated.
 */
/** Error-less matcher evidence never reads as confident, however often it repeats. */
function downgradedConfidence(finding) {
  const mapped = SIGNAL_CONFIDENCE[finding.confidence] ?? 0
  const missing = Array.isArray(finding.missingEvidence) ? finding.missingEvidence : []
  return missing.length > 0 ? Math.min(mapped, 0.4) : mapped
}

/**
 * The signals an input may carry for matcher `findings`, bound to `scope` (the builder's
 * `${subject}:${objective}`): a finding with a foreign, duplicate or out-of-input attempt,
 * or with empty, duplicate or non-token evidence, is dropped whole — never trimmed into an
 * apparently actionable subset. Recovered findings ride along as history; the judge ignores
 * them.
 */
export function refereeSignals(findings, attempts, scope) {
  if (!Array.isArray(findings) || !isToken(scope)) {
    return []
  }
  const named = new Set(attempts)
  const seen = new Set()
  const complete = (list, valid) =>
    Array.isArray(list) &&
    list.length > 0 &&
    list.every(valid) &&
    new Set(list).size === list.length
  return findings
    .filter(
      (finding) =>
        finding?.version === 1 &&
        SIGNAL_PATTERNS.includes(finding.pattern) &&
        (finding.status === 'open' || finding.status === 'recovered') &&
        complete(finding.attempts, (attempt) => named.has(attempt)) &&
        complete(finding.evidence, (id) => isToken(id))
    )
    .map((finding) => ({
      version: 1,
      pattern: finding.pattern,
      scope,
      status: finding.status,
      confidence: downgradedConfidence(finding),
      evidence: finding.evidence.slice(0, REFEREE_ATTEMPT_LIMIT),
      attempts: [...finding.attempts],
      count: isCount(finding.count) ? finding.count : 0,
      firstIndex: isCount(finding.firstIndex) ? finding.firstIndex : 0
    }))
    .sort((a, b) => a.pattern.localeCompare(b.pattern) || a.firstIndex - b.firstIndex)
    .filter((signal) => {
      const key = `${signal.pattern}:${signal.scope}:${signal.attempts.join(',')}`
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
    .map(({ firstIndex: _firstIndex, ...signal }) => signal)
    .slice(0, REFEREE_ATTEMPT_LIMIT)
}

/** The session an adaptive handoff gives the next attempt, or null when no advice may decide it. */
export function refereeHandoffChoice({ recommendation, effective }) {
  if (!recommendation || !effective) {
    return null
  }
  const { reason } = recommendation
  if (effective.action === 'reset') {
    return { policy: 'evidence-only', reason }
  }
  return effective.action === 'continue' ? { policy: 'continue', reason } : null
}
