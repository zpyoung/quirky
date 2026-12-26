import { settledIterationsOf } from '../../shared/fork-loops/adaptive-evidence-groups'
import type { ObservationReason } from '../../shared/fork-loops/loop-decision-rules'
import { UNMETERED_CALLS, type LoopCallMeter, type LoopCallRound } from './loop-call-meter'
import type { LoopCriticReviewer } from './loop-critic'
import type { LoopCriticStore } from './loop-critic-store'
import type { StoredLoop } from './loop-database'
import type { LoopTargets } from './loop-driver-types'
import type { LoopStore } from './loop-store'

type CriticRoundDeps = {
  loops: Pick<LoopStore, 'listIterations'>
  reviewer: Pick<LoopCriticReviewer, 'review'>
  reviews: Pick<LoopCriticStore, 'file'>
  meterFor?(round: LoopCallRound): LoopCallMeter
}

/**
 * One review of finished work, for a decision that asks for `CRITIC_SIGNAL_ID`. It files its own
 * observation, so the round measures nothing else and records nothing again.
 */
export class LoopCriticRound {
  constructor(private readonly deps: CriticRoundDeps) {}

  /** Null when it was cut short or there is nothing to review; nothing was filed then. */
  async run({
    loop,
    scope,
    reason,
    input,
    verifies,
    targets,
    signal,
    readInput
  }: {
    loop: StoredLoop
    scope: string
    reason: ObservationReason
    /** The workspace it is asked about; null when the host can't identify it. */
    input: string | null
    /** See `LoopCallRound`. */
    verifies?: string
    targets: LoopTargets | null
    signal: AbortSignal
    /** Identifies the workspace again once the critic has answered. */
    readInput(): Promise<string | null>
  }): Promise<{
    input: string | null
    /** False when files of a checkpoint were restored meanwhile, so the review was thrown away. */
    isFiled: boolean
  } | null> {
    const { loops, reviewer, reviews, meterFor } = this.deps
    const { agents: plan } = loop.config
    const iteration = settledIterationsOf(loops.listIterations(loop.id), scope).at(-1)
    if (!plan?.critic || !loop.objective || !iteration) {
      return null
    }
    const reply = await reviewer.review({
      loop,
      critic: plan.critic,
      objectiveRevision: loop.objective.revision,
      scope,
      iteration,
      input,
      targets,
      meter:
        meterFor?.({ loopId: loop.id, reason, ...(verifies === undefined ? {} : { verifies }) }) ??
        UNMETERED_CALLS,
      signal
    })
    if (!reply) {
      return null
    }
    const inputAfter = await readInput()
    if (signal.aborted) {
      return null
    }
    const { restoreEpoch } = loop
    return {
      input: inputAfter,
      isFiled: reviews.file(loop.id, reply, { inputAfter, restoreEpoch })
    }
  }
}
