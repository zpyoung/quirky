import { z } from 'zod'
import type { ProgressFinding } from '../../packages/plugin-sdk/progress-matcher'
import type { LoopAttempt, LoopAttemptScope } from './loop-attempt'
import { loopProgressFindings } from './loop-progress-matcher'
import {
  STAGNATION_WINDOW,
  firstPasses,
  improvement,
  isAtLeast,
  isNoisy,
  measuredProgress,
  meetsTarget,
  outcomeOf,
  outcomeProgress,
  type Measured,
  type Progress
} from './loop-attempt-progress'

const LOOP_ATTEMPT_FINDING_VERSION = 1
const LOOP_ATTEMPT_SIGNAL_WINDOW = 200

export const LoopAttemptSignalSchema = z.enum([
  'stagnation',
  'alternation',
  'diminishing-returns',
  'regression',
  'fixation',
  'objective-drift'
])
export type LoopAttemptSignal = z.infer<typeof LoopAttemptSignalSchema>

export type LoopSignalConfidence = 'high' | 'medium' | 'low'
type LoopSignalBasis =
  | 'measurement'
  | 'check-outcome'
  | 'tree'
  | 'claimed-approach'
  | 'failure-signature'
  | 'objective-scope'
type LoopSignalGap = 'input-identity' | 'target' | 'claimed-approach' | 'changed-paths'
type LoopSignalReset =
  | 'gain'
  | 'larger-gain'
  | 'recovery'
  | 'restore'
  | 'steer-or-edit'
  | 'new-approach'
  | 'in-scope-work'
  | 'new-scope'
  | 'new-input'
  | 'healthy-sample'

type LoopAttemptRef = Pick<LoopAttempt, 'n' | 'attempt'>

/** Advice for a policy to weigh. It never pauses, resets or completes a loop by itself. */
export type LoopAttemptFinding = {
  version: typeof LOOP_ATTEMPT_FINDING_VERSION
  signal: LoopAttemptSignal
  scope: LoopAttemptScope
  confidence: LoopSignalConfidence
  evidence: {
    basis: LoopSignalBasis
    attempts: LoopAttemptRef[]
    /** The first and last measured values used. Null when the finding isn't about a measure. */
    reference: number | null
    latest: number | null
  }
  /** Attempts the signal needs, besides the one it compares against. */
  minimumWindow: number
  missingEvidence: LoopSignalGap[]
  clearedBy: readonly LoopSignalReset[]
  /** Older attempts that couldn't be read, so an earlier value or approach may be unseen. */
  olderAttemptsDropped: number
}

type Found = {
  confidence: LoopSignalConfidence
  basis: LoopSignalBasis
  attempts: readonly LoopAttempt[]
  minimumWindow: number
  missing?: LoopSignalGap[]
}

const ALTERNATION_WINDOW = 3
const DIMINISHING_WINDOW = 3
const FIXATION_WINDOW = 4
const DRIFT_WINDOW = 3
const DIMINISHED_SHARE = 1 / 4

const NEW_WINDOW = ['new-scope', 'new-input', 'healthy-sample'] as const
export const LOOP_SIGNAL_CLEARED_BY: Record<LoopAttemptSignal, readonly LoopSignalReset[]> = {
  stagnation: ['gain', 'steer-or-edit', ...NEW_WINDOW],
  alternation: ['gain', 'steer-or-edit', 'new-approach', ...NEW_WINDOW],
  'diminishing-returns': ['larger-gain', ...NEW_WINDOW],
  regression: ['recovery', 'restore', ...NEW_WINDOW],
  fixation: ['new-approach', 'gain', ...NEW_WINDOW],
  'objective-drift': ['in-scope-work', 'new-scope']
}

function byRow(left: LoopAttempt, right: LoopAttempt): number {
  return left.n - right.n || left.attempt - right.attempt
}

/** The trailing items that all share the last item's key. */
function trailingRun<T>(items: readonly T[], keyOf: (item: T) => string): T[] {
  const last = items.at(-1)
  if (last === undefined) {
    return []
  }
  const key = keyOf(last)
  return items.slice(items.findLastIndex((item) => keyOf(item) !== key) + 1)
}

function scopeKey({ loopId, scope }: LoopAttempt): string {
  return JSON.stringify([
    loopId,
    scope.objectiveRevision,
    scope.queueItemId,
    scope.measureDefinition
  ])
}

/** Diagnosis, waiting, healthy samples and attempts without a verified result never count. */
function isJudged({ activity, disposition }: LoopAttempt): boolean {
  return (
    activity === 'work' &&
    (disposition === 'advanced' || disposition === 'unchanged' || disposition === 'regressed')
  )
}

function measureKey({ input, verified }: LoopAttempt): string {
  const measurement = verified.measurement
  return JSON.stringify([
    input.identity,
    measurement?.unit,
    measurement?.better,
    measurement?.minimumChange,
    measurement?.target
  ])
}

/** Compares claims by their words, so punctuation doesn't make one approach look like two. */
export function comparableClaim(claim: string | null): string | null {
  // Two claims can differ only in the part that was redacted.
  if (claim === null || claim.includes('[redacted')) {
    return null
  }
  return (
    claim
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim() || null
  )
}

function claimedApproach({ claimed }: LoopAttempt): string | null {
  return comparableClaim(claimed.approach)
}

function failureSignature({ verified }: LoopAttempt): string | null {
  return verified.failureSignature
}

function resultingTree({ verified }: LoopAttempt): string | null {
  // An unchanged tree says nothing about which approach was tried.
  return (verified.changedPaths ?? 0) > 0 ? verified.treeAfter : null
}

type ApproachRun = { key: string; attempts: LoopAttempt[] }

function approachRuns(
  attempts: readonly LoopAttempt[],
  keyOf: (attempt: LoopAttempt) => string | null
): ApproachRun[] {
  const runs: ApproachRun[] = []
  for (const attempt of attempts) {
    const key = keyOf(attempt)
    const current = runs.at(-1)
    if (key !== null && current?.key === key) {
      current.attempts.push(attempt)
    } else if (key !== null) {
      runs.push({ key, attempts: [attempt] })
    }
  }
  return runs
}

function findStagnation({ flat, reference }: Progress, measured: boolean): Found | null {
  if (flat.length < STAGNATION_WINDOW || reference === null) {
    return null
  }
  const attempts = [reference, ...flat]
  const noisy = attempts.some(({ verified }) =>
    measured
      ? verified.measurement?.reliability === 'noisy'
      : verified.observations.some(
          ({ outcome, reliability }) => outcome === 'failed' && reliability === 'noisy'
        )
  )
  return {
    confidence: noisy ? 'medium' : 'high',
    basis: measured ? 'measurement' : 'failure-signature',
    attempts,
    minimumWindow: STAGNATION_WINDOW
  }
}

function findAlternation({ tried }: Progress, measured: boolean): Found | null {
  const found = (runs: ApproachRun[], basis: LoopSignalBasis): Found | null => {
    const returned = runs.length >= ALTERNATION_WINDOW && runs.at(-1)?.key === runs.at(-3)?.key
    if (!returned) {
      return null
    }
    const twice = runs.length > ALTERNATION_WINDOW && runs.at(-2)?.key === runs.at(-4)?.key
    return {
      confidence: twice || basis === 'tree' ? 'high' : 'medium',
      basis,
      attempts: runs.slice(twice ? -4 : -3).flatMap((run) => run.attempts),
      minimumWindow: ALTERNATION_WINDOW
    }
  }
  const byTree = found(approachRuns(tried, resultingTree), 'tree')
  if (byTree) {
    return byTree
  }
  const claims = approachRuns(tried, claimedApproach)
  if (claims.length === 0) {
    const byFailure = found(approachRuns(tried, failureSignature), 'failure-signature')
    return byFailure && { ...byFailure, missing: ['claimed-approach'] }
  }
  const signatureAt = (index: number) =>
    claims.at(index)?.attempts.at(-1)?.verified.failureSignature ?? null
  // Returning to planned work is normal; without a measure, only the same failure shows no gain.
  const isUnimproved = measured || (signatureAt(-1) !== null && signatureAt(-1) === signatureAt(-3))
  return isUnimproved ? found(claims, 'claimed-approach') : null
}

function findFixation({ tried, flat, reference }: Progress): Found | null {
  const unimproved = tried.filter((attempt) => attempt === reference || flat.includes(attempt))
  const attempts = unimproved.slice(-FIXATION_WINDOW)
  if (
    attempts.length < FIXATION_WINDOW ||
    attempts.every(({ verified }) => verified.changedPaths === 0)
  ) {
    return null
  }
  const claims = attempts.map(claimedApproach)
  const distinctClaims = new Set(claims.filter((claim) => claim !== null))
  const diagnoses = new Set(
    attempts.map(({ claimed }) => comparableClaim(claimed.hypothesis)).filter((key) => key !== null)
  )
  const signatures = new Set(attempts.map(failureSignature))
  const sameFailure = signatures.size === 1 && !signatures.has(null)
  if (distinctClaims.size > 1 || diagnoses.size > 1 || (!sameFailure && claims.includes(null))) {
    return null
  }
  const missing: LoopSignalGap[] = distinctClaims.size === 0 ? ['claimed-approach'] : []
  const changesSeen = attempts.some(({ verified }) => (verified.changedPaths ?? 0) > 0)
  const confidence = sameFailure ? 'high' : 'medium'
  return {
    confidence: changesSeen ? confidence : lowered(confidence),
    basis: sameFailure ? 'failure-signature' : 'claimed-approach',
    attempts,
    minimumWindow: FIXATION_WINDOW,
    missing: changesSeen ? missing : [...missing, 'changed-paths']
  }
}

function findDiminishingReturns({ gains }: Progress, readings: readonly Measured[]): Found | null {
  const latest = readings.at(-1)?.measurement
  const [first, second, third] = gains.slice(-DIMINISHING_WINDOW)
  if (!latest || !first || !second || !third || meetsTarget(latest)) {
    return null
  }
  const shrinking = first.size > second.size && second.size > third.size
  return shrinking && third.size <= first.size * DIMINISHED_SHARE
    ? {
        confidence: 'medium',
        basis: 'measurement',
        attempts: [first.from, first.attempt, second.attempt, third.attempt],
        minimumWindow: DIMINISHING_WINDOW,
        missing: latest.target === null ? ['target'] : []
      }
    : null
}

function bestOf(readings: readonly Measured[]): Measured | null {
  return readings.reduce<Measured | null>(
    (best, reading) =>
      best === null || improvement(best.measurement, reading.measurement) > 0 ? reading : best,
    null
  )
}

function findMeasuredRegression(readings: readonly Measured[]): Found | null {
  const regressedBy = (window: number): Found | null => {
    const recent = readings.slice(-window)
    const best = bestOf(readings.slice(0, -window))
    if (!best || recent.length < window) {
      return null
    }
    const { minimumChange } = best.measurement
    const noisy = isNoisy(best.measurement, ...recent.map(({ measurement }) => measurement))
    // Without a minimum, noise alone is always a little worse than the best reading.
    if (noisy && minimumChange === 0) {
      return null
    }
    return (window > 1 || !noisy) &&
      recent.every(({ measurement }) =>
        isAtLeast(-improvement(best.measurement, measurement), minimumChange, best.measurement)
      )
      ? {
          confidence: noisy ? 'medium' : 'high',
          basis: 'measurement',
          attempts: [best.attempt, ...recent.map(({ attempt }) => attempt)],
          minimumWindow: window
        }
      : null
  }
  return regressedBy(1) ?? regressedBy(2)
}

function findOutcomeRegression(readings: readonly LoopAttempt[]): Found | null {
  for (const failed of readings.at(-1)?.verified.observations ?? []) {
    const results = readings.flatMap((attempt) =>
      attempt.verified.observations
        .filter(({ id, outcome }) => id === failed.id && outcome !== 'unknown')
        .map((observation) => ({ attempt, observation }))
    )
    const lastPass = results.findLastIndex(({ observation }) => observation.outcome === 'passed')
    const failures = results.slice(lastPass + 1)
    const pass = results[lastPass]
    if (failed.outcome !== 'failed' || !pass) {
      continue
    }
    const noisy = [pass, ...failures].some(({ observation }) => observation.reliability === 'noisy')
    const minimumWindow = noisy ? 2 : 1
    if (failures.length >= minimumWindow) {
      return {
        confidence: noisy ? 'medium' : 'high',
        basis: 'check-outcome',
        attempts: [pass.attempt, ...failures.map(({ attempt }) => attempt)],
        minimumWindow
      }
    }
  }
  return null
}

function findDrift(attempts: readonly LoopAttempt[]): Found | null {
  const scoped = attempts
    .filter(({ activity, verified }) => activity === 'work' && verified.inScope !== null)
    .slice(-DRIFT_WINDOW)
  return scoped.length === DRIFT_WINDOW && scoped.every(({ verified }) => !verified.inScope)
    ? {
        confidence: 'medium',
        basis: 'objective-scope',
        attempts: scoped,
        minimumWindow: DRIFT_WINDOW
      }
    : null
}

function lowered(confidence: LoopSignalConfidence): LoopSignalConfidence {
  return confidence === 'high' ? 'medium' : 'low'
}

/** Whether an attempt is at or after a position in the run. */
function attemptsFrom(
  attempts: readonly LoopAttempt[],
  index: number
): (attempt: LoopAttempt) => boolean {
  const recent = new Set(attempts.slice(Math.max(0, index)))
  return (attempt) => recent.has(attempt)
}

function progressWithin(progress: Progress, keep: (attempt: LoopAttempt) => boolean): Progress {
  return { ...progress, tried: progress.tried.filter(keep), flat: progress.flat.filter(keep) }
}

const MATCHER_SIGNAL: Record<
  ProgressFinding['pattern'],
  { signal: LoopAttemptSignal; basis: LoopSignalBasis }
> = {
  'identical-failure-retry': { signal: 'fixation', basis: 'failure-signature' },
  'unchanged-read': { signal: 'stagnation', basis: 'tree' },
  alternation: { signal: 'alternation', basis: 'tree' },
  'spend-without-gain': { signal: 'stagnation', basis: 'measurement' },
  'overlapping-delegation': { signal: 'fixation', basis: 'claimed-approach' },
  regression: { signal: 'regression', basis: 'check-outcome' }
}

const MATCHER_GAP: Record<string, LoopSignalGap> = {
  'input-missing': 'input-identity',
  'approach-missing': 'claimed-approach',
  'change-missing': 'changed-paths'
}

function attemptRefOf(token: string): LoopAttemptRef | null {
  const [n, attempt] = token.split(':').map(Number)
  return Number.isSafeInteger(n) && Number.isSafeInteger(attempt) ? { n, attempt } : null
}

/**
 * Shared-matcher findings the signals above did not already explain, in signal form so the
 * timeline and other signal readers see them. Same evidence is never reported twice, and the
 * matcher stays advisory: the referee and loop policy still decide.
 */
function matcherSignalFindings(
  attempts: readonly LoopAttempt[],
  droppedAttempts: number,
  own: readonly LoopAttemptFinding[],
  gained: ReadonlySet<LoopAttempt>
): LoopAttemptFinding[] {
  const explained = new Set(
    own.flatMap((finding) => finding.evidence.attempts.map(({ n, attempt }) => `${n}:${attempt}`))
  )
  const latest = attempts.at(-1)
  if (!latest) {
    return []
  }
  const olderAttemptsDropped =
    droppedAttempts + Math.max(0, attempts.length - LOOP_ATTEMPT_SIGNAL_WINDOW)
  const byRef = new Map(
    attempts.map((attempt) => [`${attempt.n}:${attempt.attempt}`, attempt] as const)
  )
  const mapped: LoopAttemptFinding[] = []
  for (const finding of loopProgressFindings(attempts, droppedAttempts)) {
    const refs = finding.attempts.flatMap((token) => {
      const ref = attemptRefOf(token)
      return ref === null ? [] : [ref]
    })
    const { signal, basis } = MATCHER_SIGNAL[finding.pattern]
    const gainedInside = refs.some(({ n, attempt }) => {
      const found = byRef.get(`${n}:${attempt}`)
      return found !== undefined && gained.has(found)
    })
    // The signals' own bars still govern: fixation needs its full window, a proven identical
    // failure, and no check that started to pass inside the evidence.
    const blocked =
      refs.length === 0 ||
      refs.some(({ n, attempt }) => explained.has(`${n}:${attempt}`)) ||
      (signal === 'fixation' &&
        (refs.length < FIXATION_WINDOW ||
          finding.missingEvidence.includes('error-signature') ||
          gainedInside))
    if (blocked) {
      continue
    }
    for (const ref of refs) {
      explained.add(`${ref.n}:${ref.attempt}`)
    }
    mapped.push({
      version: LOOP_ATTEMPT_FINDING_VERSION,
      signal,
      scope: latest.scope,
      confidence: finding.confidence,
      evidence: { basis, attempts: refs, reference: null, latest: null },
      minimumWindow: Math.max(1, refs.length - 1),
      missingEvidence: finding.missingEvidence.flatMap((token) => {
        const gap = MATCHER_GAP[token]
        return gap === undefined ? [] : [gap]
      }),
      clearedBy: LOOP_SIGNAL_CLEARED_BY[signal],
      olderAttemptsDropped
    })
  }
  return mapped
}

/**
 * Looks for signs that a loop is stuck, in the latest run of attempts on one objective and queue
 * item. Pure and advisory: the caller's policy decides what to do.
 */
export function findLoopAttemptSignals(history: {
  attempts: readonly LoopAttempt[]
  droppedAttempts: number
}): LoopAttemptFinding[] {
  const ordered = [...history.attempts].sort(byRow)
  const run = trailingRun(ordered.slice(-LOOP_ATTEMPT_SIGNAL_WINDOW), scopeKey)
  const latest = run.at(-1)
  if (!latest) {
    return []
  }
  // Work after a healthy sample answers a new problem, not the last one.
  const judged = run.slice(run.findLastIndex((a) => a.activity === 'healthy') + 1).filter(isJudged)
  const readings = trailingRun(
    judged.flatMap((attempt): Measured[] =>
      attempt.verified.measurement ? [{ attempt, measurement: attempt.verified.measurement }] : []
    ),
    ({ attempt }) => measureKey(attempt)
  )
  const outcomes = trailingRun(
    judged.filter((attempt) => outcomeOf(attempt) !== null),
    ({ input }) => JSON.stringify(input.identity)
  )
  const measured = readings.length > 0
  const newPasses = firstPasses(outcomes)
  // A check that starts to pass is a gain, even when the measure doesn't move.
  const progress = progressWithin(
    measured ? measuredProgress(readings) : outcomeProgress(outcomes),
    attemptsFrom(run, run.findLastIndex((attempt) => newPasses.has(attempt)) + 1)
  )
  // Looked up in the whole run, because the steered or restored attempt may have no result.
  const isSinceSteer = attemptsFrom(
    run,
    run.findLastIndex(({ input }) => input.steered)
  )
  const isSinceRestore = attemptsFrom(
    run,
    run.findLastIndex(({ input }) => input.restored)
  )
  const steered = progressWithin(progress, isSinceSteer)
  const found: [LoopAttemptSignal, Found | null][] = [
    ['stagnation', findStagnation(steered, measured)],
    ['alternation', findAlternation(steered, measured)],
    ['diminishing-returns', findDiminishingReturns(progress, readings)],
    [
      'regression',
      findMeasuredRegression(readings.filter(({ attempt }) => isSinceRestore(attempt))) ??
        findOutcomeRegression(outcomes.filter(isSinceRestore))
    ],
    ['fixation', findFixation(progress)],
    ['objective-drift', findDrift(run)]
  ]
  const own: LoopAttemptFinding[] = found.flatMap(([signal, result]) => {
    if (!result) {
      return []
    }
    const values = result.attempts.map(({ verified }) =>
      result.basis !== 'check-outcome' && result.basis !== 'objective-scope'
        ? (verified.measurement?.value ?? null)
        : null
    )
    const inputKnown = result.attempts.every(({ input }) => input.identity !== null)
    return [
      {
        version: LOOP_ATTEMPT_FINDING_VERSION,
        signal,
        scope: latest.scope,
        confidence: inputKnown ? result.confidence : lowered(result.confidence),
        evidence: {
          basis: result.basis,
          attempts: result.attempts.map(({ n, attempt }) => ({ n, attempt })),
          reference: values[0] ?? null,
          latest: values.at(-1) ?? null
        },
        minimumWindow: result.minimumWindow,
        missingEvidence: [
          ...(result.missing ?? []),
          ...(inputKnown ? [] : (['input-identity'] as const))
        ],
        clearedBy: LOOP_SIGNAL_CLEARED_BY[signal],
        olderAttemptsDropped:
          history.droppedAttempts + Math.max(0, ordered.length - LOOP_ATTEMPT_SIGNAL_WINDOW)
      }
    ]
  })
  return [...own, ...matcherSignalFindings(ordered, history.droppedAttempts, own, newPasses)]
}
