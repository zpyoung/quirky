import type { LoopAttempt, LoopAttemptMeasurement } from './loop-attempt'

/** Attempts without a gain that make a loop count as stuck. */
export const STAGNATION_WINDOW = 3

export type Measured = { attempt: LoopAttempt; measurement: LoopAttemptMeasurement }

export function outcomeOf({ verified }: LoopAttempt): 'passed' | 'failed' | null {
  const outcomes = verified.observations.map(({ outcome }) => outcome)
  return outcomes.includes('failed') ? 'failed' : outcomes.includes('passed') ? 'passed' : null
}

export function improvement(from: LoopAttemptMeasurement, to: LoopAttemptMeasurement): number {
  return to.better === 'up' ? to.value - from.value : from.value - to.value
}

export function isNoisy(...readings: LoopAttemptMeasurement[]): boolean {
  return readings.some(({ reliability }) => reliability === 'noisy')
}

export function isAtLeast(change: number, minimum: number, from: LoopAttemptMeasurement): boolean {
  // Absorbs rounding, such as 0.3 - 0.2 falling just under 0.1.
  const rounding = Math.abs(from.value) * 1e-12
  return change > 0 && change + rounding >= minimum
}

export function meetsTarget({ value, better, target }: LoopAttemptMeasurement): boolean {
  return target !== null && (better === 'up' ? value >= target : value <= target)
}

/** With a target, the share of the remaining distance closed: 12, 6, 2, 1 failures is healthy. */
function gainSize(change: number, from: LoopAttemptMeasurement): number {
  if (from.target === null) {
    return change
  }
  return meetsTarget(from) ? 1 : change / Math.abs(from.target - from.value)
}

/** The change that counts as a gain: twice the minimum when a reading is noisy. */
function neededChange(from: LoopAttemptMeasurement, to: LoopAttemptMeasurement): number {
  return to.minimumChange * (isNoisy(from, to) ? 2 : 1)
}

/** The last two steps improved, at a pace that adds up to a gain within two stagnation windows. */
function isSteadilyImproving(readings: readonly Measured[]): boolean {
  const [first, second, third] = readings.slice(-3).map(({ measurement }) => measurement)
  return (
    first !== undefined &&
    second !== undefined &&
    third !== undefined &&
    improvement(first, second) > 0 &&
    improvement(second, third) > 0 &&
    improvement(first, third) * STAGNATION_WINDOW >= neededChange(first, third)
  )
}

export type Progress = {
  /** Attempts since the last gain. The first reading is one of them. */
  tried: LoopAttempt[]
  /** The tried attempts shown to be no better than an earlier reading. */
  flat: LoopAttempt[]
  reference: LoopAttempt | null
  gains: { from: LoopAttempt; attempt: LoopAttempt; size: number }[]
}

export function measuredProgress(readings: readonly Measured[]): Progress {
  const progress: Progress = { tried: [], flat: [], reference: null, gains: [] }
  let anchor: Measured | null = null
  for (const reading of readings) {
    const { attempt, measurement } = reading
    // Compared with the last gain, not the best value, so small steps add up.
    const change: number = anchor ? improvement(anchor.measurement, measurement) : 0
    if (
      anchor &&
      isAtLeast(change, neededChange(anchor.measurement, measurement), anchor.measurement)
    ) {
      progress.gains.push({
        from: anchor.attempt,
        attempt,
        size: gainSize(change, anchor.measurement)
      })
      progress.tried = []
      progress.flat = []
      anchor = reading
      continue
    }
    if (meetsTarget(measurement)) {
      progress.tried = []
      progress.flat = []
    } else {
      progress.tried.push(attempt)
      if (anchor) {
        progress.flat.push(attempt)
      }
    }
    anchor ??= reading
  }
  return {
    ...progress,
    ...(isSteadilyImproving(readings) ? { tried: [], flat: [] } : {}),
    reference: anchor?.attempt ?? null
  }
}

/** A pass/fail check can't show partial progress, so only an identical failure counts as flat. */
export function outcomeProgress(readings: readonly LoopAttempt[]): Progress {
  const progress: Progress = { tried: [], flat: [], reference: null, gains: [] }
  for (const attempt of readings) {
    if (outcomeOf(attempt) === 'passed') {
      progress.tried = []
      progress.flat = []
      progress.reference = null
      continue
    }
    const signature = attempt.verified.failureSignature
    progress.tried.push(attempt)
    if (signature !== null && signature === progress.reference?.verified.failureSignature) {
      progress.flat.push(attempt)
    } else {
      progress.flat = []
      progress.reference = signature === null ? null : attempt
    }
  }
  return progress
}

/** Attempts where a failing check passed for the first time. A flapping check counts once. */
export function firstPasses(attempts: readonly LoopAttempt[]): Set<LoopAttempt> {
  const failing = new Set<string>()
  const passed = new Set<string>()
  const improved = new Set<LoopAttempt>()
  for (const attempt of attempts) {
    for (const { id, outcome } of attempt.verified.observations) {
      if (outcome === 'failed') {
        failing.add(id)
      } else if (outcome === 'passed') {
        if (failing.has(id) && !passed.has(id)) {
          improved.add(attempt)
        }
        passed.add(id)
      }
    }
  }
  return improved
}
