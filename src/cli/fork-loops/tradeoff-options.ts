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
import {
  TRADEOFF_CHECKPOINT_POLICY,
  TRADEOFF_SETUP_PROBLEM_TEXT
} from '../../shared/fork-loops/loop-tradeoff-setup'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag
} from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { readJsonFileOption } from './json-file-option'

type Flags = Map<string, string | boolean>

/** `no-tradeoffs` is a switch, so a command that accepts these also lists it in `booleanFlags`. */
export const LOOP_TRADEOFF_FLAGS: string[] = ['tradeoffs-file', 'no-tradeoffs']
export const LOOP_CHECKPOINT_POLICY_FLAGS: string[] = ['keep-output', 'recovery', 'recovery-after']

const RECOVERIES = ['off', ...LoopCheckpointPolicySchema.shape.recovery.options] as const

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

/**
 * The checkpoint policy to send with `goal`: null keeps no more checkpoints, undefined leaves the
 * loop's own as it is.
 */
export function readCheckpointPolicy(
  flags: Flags,
  goal: AdaptiveLoopConfig | null | undefined,
  stored: LoopCheckpointPolicy | undefined
): LoopCheckpointPolicy | null | undefined {
  const outputs = getRepeatedStringFlag(flags, 'keep-output')
  const requested = getOptionalStringFlag(flags, 'recovery')
  const recovery = RECOVERIES.find((value) => value === requested)
  if (requested !== undefined && recovery === undefined) {
    throw invalid(`--recovery must be one of: ${RECOVERIES.join(', ')}`)
  }
  const explorationIterations = getOptionalNonNegativeIntegerFlag(flags, 'recovery-after')
  const comparesResults = tradeoffMetrics(goal?.objective).length > 0
  if (recovery === 'off') {
    if (outputs.length > 0 || explorationIterations !== undefined) {
      throw invalid(
        '--recovery off keeps no results, so leave out --recovery-after and --keep-output'
      )
    }
    if (comparesResults) {
      throw invalid(TRADEOFF_SETUP_PROBLEM_TEXT['needs-checkpoints'])
    }
    return null
  }
  if (outputs.length === 0 && recovery === undefined && explorationIterations === undefined) {
    return comparesResults && !stored ? TRADEOFF_CHECKPOINT_POLICY : undefined
  }
  if (!goal) {
    throw invalid(CHECKPOINTS_NEED_OBJECTIVE)
  }
  if (!comparesResults && !stored && recovery === undefined) {
    throw invalid(
      '--keep-output and --recovery-after are about the results a loop keeps, so add --recovery or --tradeoffs-file'
    )
  }
  const policy = LoopCheckpointPolicySchema.safeParse({
    ...(stored ?? TRADEOFF_CHECKPOINT_POLICY),
    ...(recovery === undefined ? {} : { recovery }),
    ...(explorationIterations === undefined ? {} : { explorationIterations }),
    ...(outputs.length === 0 ? {} : { outputs })
  })
  if (!policy.success) {
    const [issue] = policy.error.issues
    const flag = issue?.path[0] === 'explorationIterations' ? 'recovery-after' : 'keep-output'
    throw invalid(`--${flag}: ${issue?.message ?? 'not usable'}`)
  }
  return policy.data
}
