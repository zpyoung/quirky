import type { LoopAgentStep } from './loop-agent-plan'
import { LOOP_NO_PROGRESS_ITERATIONS } from './loop-types'

/** A change of session, approach or agent, reduced to what the stall count needs. */
export type WindowChange = {
  step: LoopAgentStep
  /** Only a step taken because progress stalled moves the window. */
  trigger: 'stalled' | 'low-value' | 'scheduled' | 'settings'
  isDone: boolean
  /** The iteration that had settled last. */
  afterN: number
}

/**
 * The iteration after which the stall count starts again, or null when nothing restarted it. A
 * scheduled rotation doesn't count, or a short one would switch the no-progress pause off for good.
 * A review that closed a finding does: every check already passes then, so nothing else shows a gain.
 */
export function stallWindowStart(
  changes: readonly WindowChange[],
  reviewsThatClosedFindings: readonly { n: number }[]
): number | null {
  const starts = [
    ...changes
      .filter(({ isDone, trigger }) => isDone && (trigger === 'stalled' || trigger === 'low-value'))
      .map(({ afterN }) => afterN),
    ...reviewsThatClosedFindings.map(({ n }) => n)
  ]
  return starts.length > 0 ? Math.max(...starts) : null
}

/** How many of a scope's settled iterations came after `start`. */
export function settledSince(settled: readonly { n: number }[], start: number | null): number {
  return start === null ? settled.length : settled.filter(({ n }) => n > start).length
}

/** `settledInWindow` is null when nothing restarted the count. */
export function hasFullStallWindow(settledInWindow: number | null | undefined): boolean {
  return settledInWindow == null || settledInWindow >= LOOP_NO_PROGRESS_ITERATIONS
}
