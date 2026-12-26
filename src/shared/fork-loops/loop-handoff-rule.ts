import type { HandoffChoice } from '../../packages/plugin-sdk/handoff'
import type { ProgressVerdict } from './adaptive-observation'
import type { IterationEndReason, IterationRecord } from './loop-types'

export type LoopHandoffAttempt = Pick<IterationRecord, 'check' | 'treeBefore' | 'treeAfter'> & {
  endReason: IterationEndReason | null
  queueClaim: string | null
}

/**
 * How an adaptive handoff chooses when no advice applies: keep a session that is getting somewhere,
 * and drop its assumptions, but not what the host verified, once it is not.
 */
export function loopHandoffRule(args: {
  /** Attempts whose worker was sent a prompt, oldest first. */
  attempts: readonly LoopHandoffAttempt[]
  queueClaim: string | null
  /** The host's verdict on an adaptive objective; null on a Standard loop. */
  progress: ProgressVerdict | null
  /** A person decides whether stuck work loses its session, and a yes arrives as advice. */
  asksBeforeReset: boolean
}): HandoffChoice {
  const { attempts, queueClaim, progress, asksBeforeReset } = args
  const last = attempts.at(-1)
  if (!last) {
    return { policy: 'clean', reason: 'first_attempt' }
  }
  if (last.queueClaim !== queueClaim) {
    return { policy: 'clean', reason: 'next_item' }
  }
  if (last.endReason !== 'settled') {
    return { policy: 'evidence-only', reason: 'attempt_unfinished' }
  }
  const unchanged = last.treeBefore !== null && last.treeBefore === last.treeAfter
  const isStuck = progress === 'regression' || progress === 'no-material-change' || unchanged
  if (isStuck && !asksBeforeReset) {
    return { policy: 'evidence-only', reason: 'no_progress' }
  }
  const failedTwice = attempts
    .slice(-2)
    .every(({ check, endReason }) => endReason === 'settled' && check?.ran && !check.pass)
  const fails = failedTwice && attempts.length > 1
  if (fails && !asksBeforeReset) {
    return { policy: 'handoff', reason: 'check_failed_again' }
  }
  return {
    policy: 'continue',
    reason: isStuck || fails ? 'reset_needs_approval' : 'making_progress'
  }
}
