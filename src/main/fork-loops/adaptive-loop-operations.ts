import type {
  LoopAcceptUnmeasuredParams,
  LoopDecideParams,
  LoopObjectiveDraft
} from '../../shared/fork-loops/adaptive-loop-api'
import type { LoopAttemptReport } from '../../shared/fork-loops/loop-attempt-report'
import type { LoopBudgetReport } from '../../shared/fork-loops/loop-budget-report'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { TuiAgent } from '../../shared/tui-agent'
import type { LoopCaller } from './loop-caller'

/** The host side of `AdaptiveLoopApi`. An operation left out answers that it's unavailable. */
export type AdaptiveLoopOperations = {
  budget(loopId: string): Promise<LoopBudgetReport>
  acceptUnmeasured(params: LoopAcceptUnmeasuredParams, caller: LoopCaller): Promise<LoopSnapshot>
  attempts(loopId: string, limit: number | undefined): Promise<LoopAttemptReport>
  decide(params: LoopDecideParams, caller: LoopCaller): Promise<LoopSnapshot>
  draftObjective(params: {
    worktreeId: string
    agent: TuiAgent
    prompt: string
  }): Promise<LoopObjectiveDraft>
}
