import { getAgentLabel } from '@/lib/agent-catalog'
import { MAIN_MEMBER_ID } from '../../../../shared/fork-loops/loop-agent-plan'
import type {
  LoopAgentChangeView,
  LoopAgentSessionView,
  LoopAgentsReport
} from '../../../../shared/fork-loops/loop-agent-report'
import type { LoopSnapshot } from '../../../../shared/fork-loops/loop-types'
import { isTuiAgent } from '../../../../shared/tui-agent-config'

type NamedAgent = { member: string; agent: string; model?: string | null }

/** An agent id this version doesn't know is shown as it is. */
export function agentLabel(agent: string): string {
  return isTuiAgent(agent) ? getAgentLabel(agent) : agent
}

/** The agent's name, with its model only where the name alone could mean two of them. */
function agentName({ agent, model }: NamedAgent, known: readonly NamedAgent[]): string {
  const alike = new Set(
    known
      .filter((other) => other.agent === agent)
      .map((other) => `${other.member}:${other.model ?? ''}`)
  )
  return alike.size > 1 && model ? `${agentLabel(agent)} (${model})` : agentLabel(agent)
}

/** Names the members of a loop's plan as it is now. */
export function planMemberName({ agent, config, agents }: LoopSnapshot, id: string): string {
  const members: NamedAgent[] = [
    { member: MAIN_MEMBER_ID, agent },
    ...(config.agents?.pool ?? []).map((member) => ({ ...member, member: member.id }))
  ]
  const named =
    members.find(({ member }) => member === id) ??
    (agents?.builder.member === id ? agents.builder : undefined)
  return named ? agentName(named, members) : id
}

/** Names who a past change was between; a later edit can give the same member another agent. */
export function changeAgentNames(
  { from, to, at }: Pick<LoopAgentChangeView, 'from' | 'to' | 'at'>,
  { members, sessions }: Pick<LoopAgentsReport, 'members' | 'sessions'>
): { from: string; to: string } {
  const current = members.map((member) => ({ ...member, member: member.id }))
  const known: NamedAgent[] = [...current, ...sessions]
  const nameOf = (id: string, session: LoopAgentSessionView | undefined): string => {
    const named = session ?? current.find(({ member }) => member === id)
    return named ? agentName(named, known) : id
  }
  const of = (id: string): LoopAgentSessionView[] => sessions.filter(({ member }) => member === id)
  return {
    from: nameOf(
      from,
      of(from).findLast(({ startedAt }) => startedAt <= at)
    ),
    to: nameOf(to, of(to).find(({ startedAt }) => startedAt >= at) ?? of(to).at(-1))
  }
}

/** Who made an attempt: the last session that had come up by the time it ended, or null. */
export function attemptSession(
  { time }: { time: { endedAt: number } },
  sessions: readonly LoopAgentSessionView[]
): LoopAgentSessionView | null {
  return (
    sessions.findLast(
      ({ state, startedAt }) =>
        state !== 'starting' && state !== 'failed' && startedAt <= time.endedAt
    ) ?? null
  )
}
