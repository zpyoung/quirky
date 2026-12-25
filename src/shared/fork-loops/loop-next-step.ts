import type { LoopNextStep } from './loop-agent-report'
import type { LoopAgentPlan } from './loop-agent-plan'
import { chooseLoopStrategy, type LoopStrategyInput } from './loop-strategy-decision'
import { LOOP_NO_PROGRESS_ITERATIONS } from './loop-types'

/**
 * What the loop will do by itself next, so a person can stop it first. It asks the rules that will
 * decide, so the preview can't promise anything else, unless a member's state changes before then.
 */
export function describeNextStep({
  plan,
  settledWithoutGain,
  settledSinceRotation,
  ...state
}: Omit<LoopStrategyInput, 'plan' | 'trigger'> & {
  plan: Pick<LoopAgentPlan, 'exploration' | 'rotateEvery' | 'maxChanges' | 'critic'>
  /** Settled iterations since the last gain or step, whichever came later. */
  settledWithoutGain: number
  settledSinceRotation: number
}): LoopNextStep | null {
  const { rotateEvery } = plan
  const cause = rotateEvery === undefined ? ('if-stalled' as const) : ('scheduled' as const)
  const afterIterations = Math.max(
    0,
    rotateEvery === undefined
      ? LOOP_NO_PROGRESS_ITERATIONS - settledWithoutGain
      : rotateEvery - settledSinceRotation
  )
  const { iterationsLeft } = state
  const decision = chooseLoopStrategy({
    ...state,
    plan,
    iterationsLeft: iterationsLeft === null ? null : Math.max(0, iterationsLeft - afterIterations),
    trigger:
      rotateEvery === undefined
        ? { kind: 'stalled' }
        : { kind: 'scheduled', settledSinceRotation: rotateEvery }
  })
  switch (decision.kind) {
    case 'change':
      return { kind: cause, step: decision.step, to: decision.to, afterIterations }
    case 'pause':
      return { kind: 'pause', cause, detail: decision.detail, afterIterations }
    case 'keep':
      return decision.reason === 'changes-used-up' || decision.reason === 'reset-limit'
        ? { kind: 'rotation-ended', reason: decision.reason }
        : plan.critic
          ? { kind: 'review' }
          : null
  }
}
