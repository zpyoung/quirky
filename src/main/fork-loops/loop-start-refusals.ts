import type { LoopErrorCode } from '../../shared/fork-loops/loop-types'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import type { NestedAdmission, NestedStart, NestedWorkHost } from './loop-nested-start'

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

/** Loops that can't be asked refuse the start: an error would read as an agent that may run. */
export async function admitStart(
  loops: Pick<NestedWorkHost, 'begin'>,
  start: NestedStart
): Promise<NestedAdmission> {
  if (start.cause?.problem) {
    return { status: 'refused', reason: start.cause.problem }
  }
  try {
    return await loops.begin(start)
  } catch (error) {
    if (error instanceof LoopStartUnknownError) {
      throw error
    }
    const detail = error instanceof Error ? error.message : String(error)
    return { status: 'refused', reason: `Loops can't record this start: ${detail}` }
  }
}
