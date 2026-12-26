import { isSubagentBlock } from '../../shared/native-chat-types'
import { agentSessionSpend, MICROS_PER_USD } from '../../shared/agent-session-spend'
import type { AgentJournalSnapshot } from '../../shared/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { childSessions } from '../plugins/plugin-child-sessions'
import { readPluginChat } from '../plugins/plugin-chat-reads'
import { pluginSessionEvidence } from '../plugins/plugin-session-evidence'
import type { FoundLaunch, LaunchRow } from '../plugins/plugin-session-launches'
import { pluginSessionRuntime, requireChatHost } from '../plugins/plugin-session-runtime'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { readStructuredAgentSessionRecord } from '../runtime/structured-worker-authority'
import type { ProviderSessionCost } from '../usage/provider-session-cost'
import { sourceKeyOf } from './loop-attempt-spending'
import type { LoopEvidenceTools } from './loop-driver-types'
import { isAtWork, type NestedSeen } from './loop-nested-work-store'
import { sessionCostOf, usageProviderFor } from './loop-usage'
import {
  chatAddress,
  replacingChatOf,
  type NestedAddress,
  type NestedOrigin
} from './loop-nested-start'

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
  /** The chat that a specialist or a consulted peer works for; the chat itself for any other. */
  leadOf(chatSessionId: string): string
  /** What became of a start whose answer was lost. */
  find(origin: NestedOrigin): Promise<FoundStart>
  look(agent: NestedAgent): Promise<NestedSeen>
  /** Where its usage is counted; null until the agent said so, and for agents nobody can read. */
  sourceOf(agent: NestedAgent): NestedSource | null
  /** The running total of one source, without starting its agent. A chat's holds what the
   *  specialists and peers that work for it cost. Null is unknown. */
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

type ChatHost = Awaited<ReturnType<typeof requireChatHost>>

/** The sessions of the specialists and peers that ever worked for a chat. */
function peersOf({ deps }: ChatHost, leadSessionId: string): AgentSessionRecord[] {
  return deps.store.listRecords().filter(({ peerOf }) => peerOf?.leadSessionId === leadSessionId)
}

async function spendOf(chats: ChatHost, { sessionId, provider }: AgentSessionRecord) {
  const { items, submissions } = await chats.journalSnapshot(sessionId)
  const { micros, isKnown, isMissing } = agentSessionSpend(items)
  // one that was never given anything to do has cost nothing
  const isUntold = !isKnown && submissions.some(({ dispatchState }) => dispatchState !== 'rejected')
  return { micros, isKnown, isPartial: isMissing || isUntold || omitsSubagents(provider, items) }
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
  const evidence = pluginSessionEvidence(runtime)
  const lookup = (agent: NestedAgent) =>
    childSessions(host, evidence, async () => ({
      starting: false,
      launch: launchOf(agent)
    }))

  const seenOf = async (agent: NestedAgent): Promise<NestedSeen> => {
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

  /** A chat is at rest only once everyone who works for it is. */
  const lookAtChat = async (agent: NestedAgent): Promise<NestedSeen> => {
    const seen = await seenOf(agent)
    if (isAtWork(seen)) {
      return seen
    }
    const { sessionId } = agent.address
    const chats = await requireChatHost(runtime)
    if (chats.consultLifecycle?.replacement.isWorking(sessionId)) {
      return 'working'
    }
    const running = peersOf(chats, sessionId).filter((peer) => !evidence.chatExited(peer.sessionId))
    const peers = await Promise.all(
      running.map(({ sessionId: id, provider, location }) =>
        seenOf({ address: chatAddress(id, location.workspaceId), agent: provider })
      )
    )
    if (peers.some(isAtWork)) {
      return 'working'
    }
    if (peers.includes('unknown')) {
      return 'unknown'
    }
    return peers.length > 0 && seen === 'exited' ? 'idle' : seen
  }

  const costOfChat = async (sessionId: string): Promise<ProviderSessionCost | null> => {
    const chats = await requireChatHost(runtime)
    const record = chats.deps.store.getRecord(sessionId)
    if (!record) {
      return null
    }
    const spends = await Promise.all(
      [record, ...peersOf(chats, sessionId)].map((each) => spendOf(chats, each))
    )
    return spends.some(({ isKnown }) => isKnown)
      ? {
          costUsd: spends.reduce((sum, { micros }) => sum + micros, 0) / MICROS_PER_USD,
          isPartial: spends[0]?.isKnown !== true || spends.some(({ isPartial }) => isPartial)
        }
      : null
  }

  const stopChat = async (agent: NestedAgent): Promise<boolean> => {
    const { sessionId } = agent.address
    const isGone = await lookup(agent)
      .stop('loops', '', 'agent')
      .catch(() => false)
    const chats = await requireChatHost(runtime)
    const isExited = (each: { sessionId: string }): boolean => evidence.chatExited(each.sessionId)
    const closePeers = () =>
      Promise.allSettled(
        peersOf(chats, sessionId)
          .filter((peer) => !isExited(peer))
          .map((peer) => host.stopChat(peer.sessionId))
      )
    const clearing = Promise.allSettled([chats.consultLifecycle?.replacement.clear(sessionId)])
    // a turn that doesn't end by itself would hold up the clearing
    await closePeers()
    const [ended] = await clearing
    await closePeers()
    // what ended last may have woken the chat, so all of them are looked at again
    return (
      isGone &&
      ended.status === 'fulfilled' &&
      [agent.address, ...peersOf(chats, sessionId)].every(isExited)
    )
  }

  return {
    leadOf: (sessionId) =>
      readStructuredAgentSessionRecord(sessionId)?.peerOf?.leadSessionId ?? sessionId,

    async find(origin) {
      const replacing = replacingChatOf(origin)
      if (replacing !== null) {
        const { store } = (await requireChatHost(runtime)).deps
        const record = store.isSessionUnreadable(replacing) ? null : store.getRecord(replacing)
        return record
          ? { address: chatAddress(replacing, record.location.workspaceId) }
          : store.isSessionUnreadable(replacing)
            ? 'unknown'
            : 'missing'
      }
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
            sourceKey: sourceKeyOf(agent, session.sessionId),
            // the hooks name the workspace as the usage scan does, which a plugin need not
            workspaceId: session.worktreeId ?? address.workspaceId
          }
        : null
    },

    async costOf({ address, agent }, sourceKey) {
      if (sourceKey.startsWith(CHAT_SOURCE)) {
        return costOfChat(sourceKey.slice(CHAT_SOURCE.length))
      }
      if (!isTuiAgent(agent) || !sourceKey.startsWith(sourceKeyOf(agent, ''))) {
        return null
      }
      const totals = await tools.readSessionUsage?.(
        sourceKey.slice(sourceKeyOf(agent, '').length),
        address.workspaceId,
        agent
      )
      return totals ? sessionCostOf(totals) : null
    },

    stop: (agent) =>
      agent.address.surface === 'chat' ? stopChat(agent) : lookup(agent).stop('loops', '', 'agent')
  }
}

export function addressOf(
  session: Omit<NestedAddress, 'workspaceId'>,
  workspaceId: string
): NestedAddress {
  const { surface, sessionId, handle, paneKey, startedAt } = session
  return { surface, sessionId, handle, paneKey, startedAt, workspaceId }
}
