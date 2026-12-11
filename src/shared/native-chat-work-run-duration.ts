// How long a work run took, from times the host recorded. Every clock read here is the execution
// host's, so starts and ends compare. A run never takes a share of its turn's duration: when the
// recorded times cannot bound it, it shows counts alone.

import {
  formatToolDuration,
  nativeChatToolDurationMs,
  readNativeChatToolTiming
} from './native-chat-tool-identity'
import type { NativeChatWorkRunStep } from './native-chat-work-run-steps'

type Interval = { start: number; end: number }

function isTime(value: number | undefined): value is number {
  return value !== undefined && Number.isFinite(value) && value >= 0
}

/** A step's observed interval, or null when one end is unknown. */
function stepInterval(step: NativeChatWorkRunStep): Interval | null {
  switch (step.kind) {
    case 'tool': {
      const timing = readNativeChatToolTiming(step.timing)
      return timing?.completedAt === undefined
        ? null
        : { start: timing.startedAt, end: timing.completedAt }
    }
    case 'thought':
      return isTime(step.observedAt) &&
        isTime(step.completedAt) &&
        step.completedAt >= step.observedAt
        ? { start: step.observedAt, end: step.completedAt }
        : null
    case 'skill':
      return isTime(step.observedAt) ? { start: step.observedAt, end: step.observedAt } : null
    case 'approval':
      return isTime(step.observedAt) &&
        isTime(step.resolvedAt) &&
        step.resolvedAt >= step.observedAt
        ? { start: step.observedAt, end: step.resolvedAt }
        : null
  }
}

function stepStart(step: NativeChatWorkRunStep): number | undefined {
  if (step.kind === 'tool') {
    const timing = readNativeChatToolTiming(step.timing)
    if (timing) {
      return isTime(step.observedAt)
        ? Math.min(timing.startedAt, step.observedAt)
        : timing.startedAt
    }
  }
  return isTime(step.observedAt) ? step.observedAt : undefined
}

/** When the run began on the host's clock: its earliest known start, or undefined. */
export function nativeChatWorkRunStartedAt(
  steps: readonly NativeChatWorkRunStep[]
): number | undefined {
  let earliest: number | undefined
  for (const step of steps) {
    const start = stepStart(step)
    if (start !== undefined && (earliest === undefined || start < earliest)) {
      earliest = start
    }
  }
  return earliest
}

/**
 * A settled run's duration in ms, or null for counts alone.
 *
 * When every step has an observed interval, the run spans the earliest start to the latest end, so
 * parallel calls count their wall time once. Otherwise (an older journal, or one untimed call) the
 * whole run is measured from its first observation to `boundaryAt`, the recorded time of whatever
 * closed it: the next visible row, or the turn's observed completion. That span includes any
 * silence before the boundary, which is still recorded time; a missing boundary, or one before the
 * run's start or before an end the run already recorded, gives null.
 */
export function nativeChatWorkRunDurationMs(
  steps: readonly NativeChatWorkRunStep[],
  boundaryAt: number | undefined
): number | null {
  if (steps.length === 0) {
    return null
  }
  const intervals = steps.map(stepInterval)
  if (intervals.every((interval): interval is Interval => interval !== null)) {
    const start = Math.min(...intervals.map((interval) => interval.start))
    const end = Math.max(...intervals.map((interval) => interval.end))
    return end - start
  }
  const start = nativeChatWorkRunStartedAt(steps)
  if (start === undefined || !isTime(boundaryAt) || boundaryAt < start) {
    return null
  }
  const latestEnd = Math.max(
    start,
    ...intervals.flatMap((interval) => (interval ? [interval.end] : []))
  )
  return boundaryAt < latestEnd ? null : boundaryAt - start
}

/** A step's own duration in ms for its label: a call's measured time, a thought's observed span,
 *  else null. */
export function nativeChatWorkRunStepDurationMs(step: NativeChatWorkRunStep): number | null {
  if (step.kind === 'tool') {
    return nativeChatToolDurationMs(step)
  }
  if (step.kind === 'thought') {
    const interval = stepInterval(step)
    return interval ? interval.end - interval.start : null
  }
  return null
}

/** "0.4s" under a second, else the chat's usual "1m 12s"; null for an unknown duration. */
export function formatNativeChatStepDuration(durationMs: number | null): string | null {
  return formatToolDuration(durationMs ?? undefined, (ms) =>
    ms < 100 ? '<0.1s' : `${(ms / 1000).toFixed(1)}s`
  )
}
