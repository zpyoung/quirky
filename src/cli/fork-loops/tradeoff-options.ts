import {
  LoopTradeoffsSchema,
  tradeoffMetrics,
  type AdaptiveLoopConfig,
  type LoopTradeoffs
} from '../../shared/fork-loops/adaptive-objective'
import {
  CHECKPOINTS_NEED_OBJECTIVE,
  LoopCheckpointPolicySchema,
  type LoopCheckpointPolicy
} from '../../shared/fork-loops/loop-checkpoint-policy'
import { TRADEOFF_CHECKPOINT_POLICY } from '../../shared/fork-loops/loop-tradeoff-setup'
import { getRepeatedStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { readJsonFileOption } from './json-file-option'

type Flags = Map<string, string | boolean>

/** `no-tradeoffs` is a switch, so a command that accepts these also lists it in `booleanFlags`. */
export const LOOP_TRADEOFF_FLAGS: string[] = ['tradeoffs-file', 'no-tradeoffs']

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** The trade-offs to set, null to remove them, or undefined when neither was asked for. */
export function readTradeoffsOption(
  flags: Flags,
  cwd: string
): Promise<LoopTradeoffs | null | undefined> {
  return readJsonFileOption(flags, cwd, {
    fileFlag: 'tradeoffs-file',
    clearFlag: 'no-tradeoffs',
    noun: 'a usable list of trade-offs',
    schema: LoopTradeoffsSchema
  })
}

/** The checkpoint policy to send with `goal`, or undefined to leave the loop's own as it is. */
export function readCheckpointPolicy(
  flags: Flags,
  goal: AdaptiveLoopConfig | null | undefined,
  stored: LoopCheckpointPolicy | undefined
): LoopCheckpointPolicy | undefined {
  const outputs = getRepeatedStringFlag(flags, 'keep-output')
  const comparesResults = tradeoffMetrics(goal?.objective).length > 0
  if (outputs.length === 0) {
    return comparesResults && !stored ? TRADEOFF_CHECKPOINT_POLICY : undefined
  }
  if (!goal) {
    throw invalid(CHECKPOINTS_NEED_OBJECTIVE)
  }
  if (!comparesResults && !stored) {
    throw invalid('--keep-output names files of the results a loop keeps, so add --tradeoffs-file')
  }
  const policy = LoopCheckpointPolicySchema.safeParse({
    ...(stored ?? TRADEOFF_CHECKPOINT_POLICY),
    outputs
  })
  if (!policy.success) {
    throw invalid(`--keep-output: ${policy.error.issues[0]?.message ?? 'not usable'}`)
  }
  return policy.data
}
