import type { LoopAgentPlan } from '../../shared/fork-loops/loop-agent-plan'
import type { LoopAgentMemberView } from '../../shared/fork-loops/loop-agent-report'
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
import type { StoredLoop } from './loop-database'
import type { LoopRecordsDatabase } from './loop-database-write'
import type { LoopEvaluatorCli } from './loop-evaluator'
import type { LoopStore } from './loop-store'

/** Everything a host needs to act on a loop's agent plan. */
export type LoopAgentServices = {
  agents: LoopAgentChangeStore
  reviews: LoopCriticStore
  standings: LoopAgentStandings
  director: LoopAgentDirector
  critic: LoopCriticRound
  reports: LoopAgentReports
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
  const standings = new LoopAgentStandings({ loops, agents, reviews, attempts, ledger })
  const members: LoopAgentServices['members'] = (loop, plan) =>
    loopAgentMembers(loop, plan, sources, {
      record: loopAgentsRecord(loop.id, agents, loops),
      now: now()
    })
  return {
    agents,
    reviews,
    standings,
    members,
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
