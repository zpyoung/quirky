import type { LoopErrorCode } from '../../shared/fork-loops/loop-types'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

/** Nothing was started, and `reason` says why. */
export function loopStartRefused(reason: string): OrchestrationError {
  const code: LoopErrorCode = 'loop_start_refused'
  return new OrchestrationError(code, reason, { effectsApplied: false })
}

/** The same request asked for an agent before, and nobody learned what became of it. */
export class LoopStartUnknownError extends OrchestrationError {
  constructor() {
    super('agent_session_operation_unknown', 'Launch outcome unknown: this agent may already run.')
  }
}
