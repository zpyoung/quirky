import { isSubagentBlock } from '../../shared/native-chat-types'
import { agentSessionSpend, MICROS_PER_USD } from '../../shared/agent-session-spend'
import type { AgentJournalSnapshot } from '../../shared/agent-session-journal-types'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { childSessions } from '../plugins/plugin-child-sessions'
import { readPluginChat } from '../plugins/plugin-chat-reads'
import { pluginSessionEvidence } from '../plugins/plugin-session-evidence'
import type { FoundLaunch, LaunchRow } from '../plugins/plugin-session-launches'
import { pluginSessionRuntime, requireChatHost } from '../plugins/plugin-session-runtime'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import type { ProviderSessionCost } from '../usage/provider-session-cost'
import type { LoopEvidenceTools } from './loop-driver-types'
import type { NestedSeen } from './loop-nested-work-store'
import { sessionCostOf, usageProviderFor } from './loop-usage'
import type { NestedAddress, NestedOrigin } from './loop-nested-start'

const CHAT_SOURCE = 'chat:'

/** Names a chat in a ledger, also one that no loop's agent started. */
export function chatSourceKey(sessionId: string): string {
  return `${CHAT_SOURCE}${sessionId}`
}

export type NestedAgent = { address: NestedAddress; agent: string }
export type NestedSource = { sourceKey: string; workspaceId: string }
export type FoundStart = { address: NestedAddress } | 'starting' | 'missing' | 'unknown'

/** What a loop asks of the agents that its own agents started, wherever they run on this host. */
export type NestedAgents = {
  /** What became of a start whose answer was lost. */
  find(origin: NestedOrigin): Promise<FoundStart>
  look(agent: NestedAgent): Promise<NestedSeen>
  /** Where its usage is counted; null until the agent said so, and for agents nobody can read. */
  sourceOf(agent: NestedAgent): NestedSource | null
  /** The running total of one source, without starting its agent. Null is unknown. */
  costOf(agent: NestedAgent, sourceKey: string): Promise<ProviderSessionCost | null>
  /** True only with proof that it ended. */
  stop(agent: NestedAgent): Promise<boolean>
}

type PaneSession = { sessionId: string; worktreeId?: string }

/** Claude's total covers its subagents. Every other chat counts its own model calls only. */
function omitsSubagents(provider: string, items: AgentJournalSnapshot['items']): boolean {
  return (
    provider !== 'claude' &&
    items.some(({ body }) => body.kind === 'message' && body.blocks.some(isSubagentBlock))
  )
}

export function createNestedAgents(deps: {
  runtime: QuirkyRuntimeService
  tools: Pick<LoopEvidenceTools, 'readSessionUsage'>
  /** The provider session that a pane's hooks named last. */
  paneSession(paneKey: string): PaneSession | null
  /** Looks up a plugin's launch; undefined when this host has no plugins. */
  findLaunch(
    origin: Extract<NestedOrigin, { kind: 'plugin' }>
  ): Promise<{ starting: boolean; launch: FoundLaunch | undefined }> | undefined
}): NestedAgents {
  const { runtime, tools } = deps
  const host = pluginSessionRuntime(runtime)

  const launchOf = ({ address, agent }: NestedAgent): LaunchRow => {
    const { workspaceId, ...session } = address
    return {
      pluginKey: 'loops',
      projectKey: '',
      workspaceId,
      hostId: 'local',
      // a chat counts as live without a tab, whoever started it
      launchId: session.surface === 'chat' ? 'chat-' : '',
      session: { ...session, agent, model: null }
    }
  }
  const lookup = (agent: NestedAgent) =>
    childSessions(host, pluginSessionEvidence(runtime), async () => ({
      starting: false,
      launch: launchOf(agent)
    }))

  const lookAtChat = async (agent: NestedAgent): Promise<NestedSeen> => {
    const chat = await readPluginChat(runtime, launchOf(agent), new Map())
    if (!chat.found) {
      return 'unknown'
    }
    return chat.state === 'ended'
      ? 'exited'
      : chat.state === 'unverifiable'
        ? 'unknown'
        : chat.state
  }

  const costOfChat = async (sessionId: string): Promise<ProviderSessionCost | null> => {
    const chats = await requireChatHost(runtime)
    const record = chats.deps.store.getRecord(sessionId)
    if (!record) {
      return null
    }
    const { items } = await chats.journalSnapshot(sessionId)
    const spend = agentSessionSpend(items)
    return spend.isKnown
      ? {
          costUsd: spend.micros / MICROS_PER_USD,
          isPartial: spend.isMissing || omitsSubagents(record.provider, items)
        }
      : null
  }

  return {
    async find(origin) {
      const found = origin.kind === 'plugin' ? await deps.findLaunch(origin) : undefined
      if (!found) {
        return 'unknown'
      }
      const { starting, launch } = found
      if (launch?.session) {
        const { agent: _agent, ...session } = launch.session
        return { address: addressOf(session, launch.workspaceId) }
      }
      return starting ? 'starting' : launch ? 'unknown' : 'missing'
    },

    async look(agent) {
      if (agent.address.surface === 'chat') {
        return lookAtChat(agent)
      }
      const [seen] = await lookup(agent).observe('loops', '', ['agent'])
      if (seen?.status !== 'launched' || seen.state === 'unverifiable') {
        return 'unknown'
      }
      return seen.state === 'idle' && seen.delegated.some(({ kind }) => kind !== 'monitor')
        ? 'working'
        : seen.state
    },

    sourceOf({ address, agent }) {
      if (address.surface === 'chat') {
        return { sourceKey: chatSourceKey(address.sessionId), workspaceId: address.workspaceId }
      }
      const session =
        address.paneKey && usageProviderFor(agent) ? deps.paneSession(address.paneKey) : null
      return session
        ? {
            sourceKey: `${agent}:${session.sessionId}`,
            // the hooks name the workspace as the usage scan does, which a plugin need not
            workspaceId: session.worktreeId ?? address.workspaceId
          }
        : null
    },

    async costOf({ address, agent }, sourceKey) {
      if (sourceKey.startsWith(CHAT_SOURCE)) {
        return costOfChat(sourceKey.slice(CHAT_SOURCE.length))
      }
      if (!isTuiAgent(agent) || !sourceKey.startsWith(`${agent}:`)) {
        return null
      }
      const totals = await tools.readSessionUsage?.(
        sourceKey.slice(agent.length + 1),
        address.workspaceId,
        agent
      )
      return totals ? sessionCostOf(totals) : null
    },

    stop: (agent) => lookup(agent).stop('loops', '', 'agent')
  }
}

export function addressOf(
  session: Omit<NestedAddress, 'workspaceId'>,
  workspaceId: string
): NestedAddress {
  const { surface, sessionId, handle, paneKey, startedAt } = session
  return { surface, sessionId, handle, paneKey, startedAt, workspaceId }
}
