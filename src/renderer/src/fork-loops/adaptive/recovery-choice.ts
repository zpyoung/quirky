import {
  LoopCheckpointPolicySchema,
  type LoopCheckpointPolicy
} from '../../../../shared/fork-loops/loop-checkpoint-policy'
import { TRADEOFF_CHECKPOINT_POLICY } from '../../../../shared/fork-loops/loop-tradeoff-setup'
import { draftLines, type AdaptiveDraft } from './adaptive-draft-state'

export type RecoveryChoice = 'off' | LoopCheckpointPolicy['recovery']

type RecoveryDraft = Pick<AdaptiveDraft, 'recovery' | 'worseIterations' | 'keepOutputs'>

/** Trade-offs compare the results a loop keeps, so with them it can't keep none. */
export function recoveryChoiceOf(choice: RecoveryChoice, comparesResults: boolean): RecoveryChoice {
  return choice === 'off' && comparesResults ? TRADEOFF_CHECKPOINT_POLICY.recovery : choice
}

export function recoveryDraftFrom(stored: LoopCheckpointPolicy | undefined): RecoveryDraft {
  const { data: policy } = LoopCheckpointPolicySchema.safeParse(
    stored ?? TRADEOFF_CHECKPOINT_POLICY
  )
  return {
    recovery: stored === undefined ? 'off' : (policy?.recovery ?? null),
    worseIterations: String((policy ?? TRADEOFF_CHECKPOINT_POLICY).explorationIterations),
    keepOutputs: (policy?.outputs ?? []).join('\n')
  }
}

/** What the loop keeps of its results; undefined for nothing. */
export function checkpointsFrom(
  { recovery, worseIterations, keepOutputs }: RecoveryDraft,
  stored: LoopCheckpointPolicy | undefined,
  comparesResults: boolean
):
  | { checkpoints: LoopCheckpointPolicy | undefined }
  | { errors: ('worseIterations' | 'keepOutputs')[] } {
  if (recovery === null) {
    return { checkpoints: stored }
  }
  const choice = recoveryChoiceOf(recovery, comparesResults)
  if (choice === 'off') {
    return { checkpoints: undefined }
  }
  const { outputs: _outputs, ...policy } = stored ?? TRADEOFF_CHECKPOINT_POLICY
  const outputs = draftLines(keepOutputs)
  const parsed = LoopCheckpointPolicySchema.safeParse({
    ...policy,
    recovery: choice,
    explorationIterations: worseIterations.trim() === '' ? undefined : Number(worseIterations),
    ...(outputs.length > 0 ? { outputs } : {})
  })
  return parsed.success
    ? { checkpoints: parsed.data }
    : {
        errors: parsed.error.issues.map(({ path }) =>
          path[0] === 'explorationIterations' ? 'worseIterations' : 'keepOutputs'
        )
      }
}
