import type {
  LoopAcceptUnmeasuredParams,
  LoopDecideParams,
  LoopObjectiveDraft
} from '../../shared/fork-loops/adaptive-loop-api'
import type { LoopDismissFindingParams } from '../../shared/fork-loops/loop-agent-api'
import type { LoopAgentsReport } from '../../shared/fork-loops/loop-agent-report'
import type { LoopAttemptReport } from '../../shared/fork-loops/loop-attempt-report'
import type { LoopBudgetReport } from '../../shared/fork-loops/loop-budget-report'
import type { LoopRaceView } from '../../shared/fork-loops/loop-race'
import type {
  LoopAnswerRaceParams,
  LoopStartRaceParams
} from '../../shared/fork-loops/loop-race-api'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { TuiAgent } from '../../shared/tui-agent'
import type { LoopCaller } from './loop-caller'

/** The host side of `LoopAgentApi`. */
type LoopAgentOperations = {
  agents(loopId: string): Promise<LoopAgentsReport>
  /** Refuses the loop's own agents. */
  dismissFinding(params: LoopDismissFindingParams, caller: LoopCaller): Promise<LoopAgentsReport>
}

/** The host side of `LoopRaceApi`. Starting and answering refuse the loop's own agents. */
type LoopRaceOperations = {
  /** Newest first. */
  races(loopId: string, limit: number | undefined): Promise<LoopRaceView[]>
  startRace(params: LoopStartRaceParams, caller: LoopCaller): Promise<LoopRaceView>
  answerRace(params: LoopAnswerRaceParams, caller: LoopCaller): Promise<LoopRaceView>
}

/** What a host may do beside `LoopService`. An operation left out answers that it's unavailable. */
export type AdaptiveLoopOperations = LoopAgentOperations &
  LoopRaceOperations & {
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
