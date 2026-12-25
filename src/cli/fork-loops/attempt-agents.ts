import { LOOPS_AGENTS_RUNTIME_CAPABILITY } from '../../shared/fork-loops/capability'
import { LOOP_AGENT_CHANNELS } from '../../shared/fork-loops/loop-agent-api'
import type {
  LoopAgentsReport,
  LoopAgentSessionView
} from '../../shared/fork-loops/loop-agent-report'
import { attemptSession } from '../../shared/fork-loops/loop-attempt-session'
import type { LoopSnapshot } from '../../shared/fork-loops/loop-types'
import type { HandlerContext } from '../dispatch'
import { agentAndModel } from './agent-name'

/** Every session the loop had; null when it only ever had one agent or the host can't say. */
export async function readLoopSessions(
  { client }: Pick<HandlerContext, 'client'>,
  capabilities: readonly string[],
  { id, agents }: LoopSnapshot
): Promise<readonly LoopAgentSessionView[] | null> {
  if (!agents || !capabilities.includes(LOOPS_AGENTS_RUNTIME_CAPABILITY)) {
    return null
  }
  const report = await client.call<LoopAgentsReport>(LOOP_AGENT_CHANNELS.agents, { loopId: id })
  return report.result.sessions
}

/** Who did the work that ended at `endedAt`; no line where the loop has no sessions to name. */
export function formatAttemptAgent(
  endedAt: number | null,
  sessions: readonly LoopAgentSessionView[] | null
): string[] {
  if (sessions === null || endedAt === null) {
    return []
  }
  const session = attemptSession({ time: { endedAt } }, sessions)
  return [`  Agent: ${session ? agentAndModel(session) : 'not recorded'}`]
}
