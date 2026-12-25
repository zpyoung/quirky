import { ineligibleText } from '../../shared/fork-loops/loop-agent-eligibility'
import {
  MAIN_MEMBER_ID,
  rotatesAgents,
  type LoopAgentPlan
} from '../../shared/fork-loops/loop-agent-plan'
import type { LoopAgentMemberView } from '../../shared/fork-loops/loop-agent-report'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import { LoopAgentChangeStore } from './loop-agent-change-store'
import { LoopAgentDirector } from './loop-agent-director'
import { LoopAgentReports } from './loop-agent-reporting'
import { loopAgentMembers, loopAgentsRecord, type AgentHostSources } from './loop-agent-host-facts'
import { LoopAgentStandings } from './loop-agent-standing'
import type { LoopAttemptRecorder } from './loop-attempt-recording'
import type { LoopAttemptStore } from './loop-attempt-store'
import type { LoopBudgetLedger } from './loop-budget-ledger'
import type { LoopCallMeter, LoopCallRound } from './loop-call-meter'
import { LoopCriticReviewer } from './loop-critic'
import { LoopCriticRound } from './loop-critic-round'
import { LoopCriticStore } from './loop-critic-store'
import { LoopStoreError, type StoredLoop } from './loop-database'
import type { LoopRecordsDatabase } from './loop-database-write'
import type { LoopEvaluatorCli } from './loop-evaluator'
import { resetAnswersIn } from './loop-reset-approval'
import type { LoopStore } from './loop-store'

/** Everything a host needs to act on a loop's agent plan. */
export type LoopAgentServices = {
  agents: LoopAgentChangeStore
  reviews: LoopCriticStore
  standings: LoopAgentStandings
  director: LoopAgentDirector
  critic: LoopCriticRound
  reports: LoopAgentReports
  /**
   * Refuses a plan that counts on another agent while none of them may take over. Call it on create,
   * with no id yet, and on an edit of the plan; it asks the host, so look at the loop again after it.
   */
  assertSomeoneCanTakeOver(
    loop: Pick<StoredLoop, 'agent' | 'launchOverrides' | 'worktreeId' | 'config'> & {
      id: string | null
    }
  ): Promise<void>
  /** Who may work on the loop as it is stored, with everything it has seen of them. */
  members(loop: StoredLoop, plan: Pick<LoopAgentPlan, 'pool'>): Promise<LoopAgentMemberView[]>
}

export function createLoopAgentServices({
  database,
  loops,
  attempts,
  recorder,
  ledger,
  sources,
  meterFor,
  changed = () => undefined,
  cli,
  now = Date.now
}: {
  database: LoopRecordsDatabase
  loops: LoopStore
  attempts: LoopAttemptStore
  recorder: Pick<LoopAttemptRecorder, 'report'>
  ledger: LoopBudgetLedger
  sources: AgentHostSources
  meterFor?(round: LoopCallRound): LoopCallMeter
  /** Publishes the loop again. */
  changed?(loopId: string): void
  /** Tests pass a scripted one; no test starts a model. */
  cli?: LoopEvaluatorCli
  now?: () => number
}): LoopAgentServices {
  const agents = new LoopAgentChangeStore(database, now)
  const reviews = new LoopCriticStore(database, loops, now)
  const standings = new LoopAgentStandings({
    loops,
    agents,
    reviews,
    attempts,
    ledger,
    resetAnswers: resetAnswersIn(database)
  })
  const membersOf = (
    loop: Parameters<LoopAgentServices['assertSomeoneCanTakeOver']>[0],
    plan: Pick<LoopAgentPlan, 'pool'>
  ): Promise<LoopAgentMemberView[]> =>
    loopAgentMembers(loop, plan, sources, {
      record: loop.id === null ? null : loopAgentsRecord(loop.id, agents, loops),
      now: now()
    })
  const members: LoopAgentServices['members'] = membersOf
  return {
    agents,
    reviews,
    standings,
    members,
    assertSomeoneCanTakeOver: async (loop) => {
      const { agents: plan } = loop.config
      if (!plan || !rotatesAgents(plan)) {
        return
      }
      const others = (await membersOf(loop, plan)).filter(({ id }) => id !== MAIN_MEMBER_ID)
      if (others.every(({ eligibility }) => !eligibility.eligible)) {
        const why = others.map(
          ({ agent, eligibility }) =>
            `${TUI_AGENT_DISPLAY_NAMES[agent]}: ${ineligibleText(eligibility)}`
        )
        throw new LoopStoreError(
          'loop_config_unsupported',
          `None of the other agents can take over. ${why.join('. ')}`
        )
      }
    },
    reports: new LoopAgentReports({
      loops,
      attempts,
      agents,
      reviews,
      standings,
      members,
      changed
    }),
    director: new LoopAgentDirector({
      agents,
      standings,
      members,
      signals: (loop) => [...new Set(recorder.report(loop).findings.map(({ signal }) => signal))]
    }),
    critic: new LoopCriticRound({
      loops,
      reviewer: new LoopCriticReviewer({ database, loops, reviews, ...(cli ? { cli } : {}) }),
      reviews,
      ...(meterFor ? { meterFor } : {})
    })
  }
}
