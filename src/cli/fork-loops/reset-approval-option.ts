import type { AdaptiveLoopConfig } from '../../shared/fork-loops/adaptive-objective'
import { RESET_APPROVAL_NEEDS_OBJECTIVE } from '../../shared/fork-loops/loop-reset-approval'
import type { LoopEditPatch } from '../../shared/fork-loops/loop-types'
import { RuntimeClientError } from '../runtime/types'
import { getBooleanFlag } from './switch-flag'

type Flags = Map<string, string | boolean>

export const LOOP_RESET_APPROVAL_FLAG = 'ask-before-reset'
export const LOOP_RESET_APPROVAL_CLEAR_FLAG = 'no-ask-before-reset'

function invalid(message: string): RuntimeClientError {
  return new RuntimeClientError('invalid_argument', message)
}

/** `ask`, null to stop asking, or undefined when neither flag was passed. */
export function readResetApprovalOption(
  flags: Flags,
  goal: AdaptiveLoopConfig | null | undefined
): LoopEditPatch['resetApproval'] {
  const asks = getBooleanFlag(flags, LOOP_RESET_APPROVAL_FLAG)
  const stops = getBooleanFlag(flags, LOOP_RESET_APPROVAL_CLEAR_FLAG)
  if (asks && stops) {
    throw invalid(
      `Choose either --${LOOP_RESET_APPROVAL_FLAG} or --${LOOP_RESET_APPROVAL_CLEAR_FLAG}, not both`
    )
  }
  if (asks && !goal) {
    throw invalid(`${RESET_APPROVAL_NEEDS_OBJECTIVE}. Add --objective`)
  }
  if (asks) {
    return 'ask'
  }
  return stops || asks === false ? null : undefined
}
