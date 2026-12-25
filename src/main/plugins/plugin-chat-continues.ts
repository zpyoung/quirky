import { join } from 'node:path'
import { z } from 'zod'
import {
  readAgentSessionLaunchBounds,
  type AgentSessionLaunchBounds
} from '../../shared/agent-session-launch-bounds'
import type { AgentJournalMessageItem } from '../../shared/agent-session-journal-types'
import { agentSessionLeaseOwnerVerdict } from '../../shared/agent-session-lease-adjudication'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../shared/constants'
import { isSlashCommandDraft } from '../../shared/native-chat-slash-commands'
import type {
  SessionContinueChatParams,
  SessionContinueChatResult
} from '../../shared/plugins/session-continuation'
import type { SessionReadChatResult } from '../../shared/plugins/session-chats'
import { SendBody } from '../../shared/rpc-contract/structured-agent-session-message-params'
import {
  structuredAgentSessionMessageSendMutation,
  structuredAgentSessionSendBody
} from '../../shared/structured-agent-session-send-mutation'
import { TUI_AGENT_DISPLAY_NAMES } from '../../shared/tui-agent-display-names'
import { isTuiAgent } from '../../shared/tui-agent-config'
import { isTuiAgentEnabled } from '../../shared/tui-agent-selection'
import { createKeyedPromiseQueue } from '../keyed-promise-queue'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/structured-agent-session-host'
import { limitedAgentSessionAllowance } from '../native-chat/agent-session-wire/structured-agent-session-limits'
import type { Store } from '../persistence'
import { mintAgentSessionOperationId } from '../runtime/orchestration/structured-pointer-operation-id'
import { clearedInto } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { structuredSessionCloseSettled } from '../runtime/structured-worker-authority'
import { savedConversationProblem } from './plugin-chat-conversation'
import { readPluginChat } from './plugin-chat-reads'
import { operationFile, operationIdOf, operationKey } from './plugin-operation-file'
import {
  chatLaunchMessageId,
  digest,
  isChatLaunch,
  type LaunchRow,
  type StartedSession
} from './plugin-session-launches'
import { requireChatHost, type PluginSessionRuntime } from './plugin-session-runtime'
import type { ContinueRefusal, SessionsPort } from './plugin-sessions'

/** Written before the message is sent, so a repeat sends it under the same id. */
const continueRow = z.strictObject({
  sessionId: z.string(),
  messageId: z.string(),
  request: z.string()
})

type StartedChat = { operationId: string; row: LaunchRow; session: StartedSession }
type ChatState = Extract<SessionReadChatResult, { found: true }>['state']

const NOT_READY: Record<Exclude<ChatState, 'idle' | 'ended'>, string> = {
  starting: 'The agent of this chat is still starting.',
  working: 'The agent of this chat is still working.',
  waiting: 'This chat waits for a person.',
  unverifiable: "Quirky can't tell whether the agent of this chat still runs."
}

function refused(code: ContinueRefusal['code'], reason: string): ContinueRefusal {
  return { status: 'refused', code, reason: reason.slice(0, 1000) }
}

/** Why the chat can't take this message within its limits, or the lower cost limit it asks for. */
function limitVerdict(
  bounds: AgentSessionLaunchBounds | null,
  costMicros: number | undefined,
  journal: Awaited<ReturnType<StructuredAgentSessionHost['conversationJournal']>>
): ContinueRefusal | { lowered: AgentSessionLaunchBounds | null } {
  if (costMicros !== undefined && bounds?.costMicros === undefined) {
    return refused('limit_raised', 'This chat was started without a cost limit.')
  }
  if (bounds === null) {
    return { lowered: null }
  }
  if (costMicros !== undefined && costMicros > (bounds.costMicros ?? 0)) {
    return refused('limit_raised', 'The cost limit of a chat can only go down.')
  }
  const asked = { ...bounds, ...(costMicros === undefined ? {} : { costMicros }) }
  const allowance = limitedAgentSessionAllowance(asked, journal)
  return 'problem' in allowance
    ? refused(allowance.problem.code, allowance.problem.message)
    : { lowered: asked.costMicros === bounds.costMicros ? null : asked }
}

/** Sends further messages in chats a plugin started, each under an id kept with its operation. */
export function chatContinuer(
  settings: Pick<Store, 'getSettings'>,
  runtime: QuirkyRuntimeService,
  sessions: Pick<PluginSessionRuntime, 'unservedReason'>,
  launches: ReturnType<typeof operationFile<LaunchRow>>,
  profileDirectory: string
) {
  const rows = operationFile(join(profileDirectory, 'plugin-chat-continues.json'), continueRow)
  const inTurn = createKeyedPromiseQueue()

  /** Only a chat this plugin started with `startChat` in this project. */
  const find = async (
    pluginKey: string,
    { projectKey, sessionId }: { projectKey: string; sessionId: string }
  ): Promise<StartedChat | null> => {
    for (const [key, row] of await launches.entries()) {
      const { session } = row
      if (
        row.pluginKey === pluginKey &&
        row.projectKey === projectKey &&
        session?.sessionId === sessionId &&
        isChatLaunch(row)
      ) {
        return { operationId: operationIdOf(key), row, session }
      }
    }
    return null
  }

  /** The operation behind each message the plugin sent in a chat of its own. */
  const messages = async ({ operationId, row, session }: StartedChat) =>
    new Map([
      [chatLaunchMessageId(row), operationId],
      ...(await rows.entries())
        .filter(([, { sessionId }]) => sessionId === session.sessionId)
        .map(([key, { messageId }]): [string, string] => [messageId, operationIdOf(key)])
    ])

  const unservedReason = async ({ location }: AgentSessionRecord): Promise<string | null> => {
    const { workspaceId, workspaceKind } = location
    // A plugin folder is no registered workspace, and is always on this Mac.
    if (workspaceId === FLOATING_TERMINAL_WORKTREE_ID) {
      return null
    }
    return sessions.unservedReason(
      workspaceKind === 'folder' && !workspaceId.startsWith('folder:')
        ? `folder:${workspaceId}`
        : workspaceId
    )
  }

  /** Why this chat takes no message now, or the lower cost limit to set before it is sent. */
  const readiness = async (
    host: StructuredAgentSessionHost,
    { sessionId, costMicros }: SessionContinueChatParams,
    { row, session }: StartedChat
  ): Promise<ContinueRefusal | { lowered: AgentSessionLaunchBounds | null }> => {
    const chat = await readPluginChat(runtime, row, new Map())
    const record = host.deps.store.getRecord(sessionId)
    if (!chat.found || !record) {
      return refused('not_found', 'No such chat.')
    }
    if (clearedInto(record) !== null) {
      return refused('conversation_lost', 'A person cleared this chat.')
    }
    const { provider } = record
    const name = isTuiAgent(provider) ? TUI_AGENT_DISPLAY_NAMES[provider] : provider
    if (provider !== session.agent) {
      return refused('conversation_lost', `A person gave this chat to ${name}.`)
    }
    if (
      !isTuiAgent(provider) ||
      !isTuiAgentEnabled(provider, settings.getSettings().disabledTuiAgents)
    ) {
      return refused('continue_failed', `${name} is turned off in Settings.`)
    }
    if (chat.state !== 'idle' && chat.state !== 'ended') {
      return refused('not_ready', NOT_READY[chat.state])
    }
    // A question stays open after its agent was shut down for being idle.
    if (host.readStatusSummary(sessionId)?.status === 'attention') {
      return refused('not_ready', NOT_READY.waiting)
    }
    const unserved = await unservedReason(record)
    if (unserved) {
      return refused('peer_offline', unserved)
    }
    const bounds = readAgentSessionLaunchBounds(record)
    if (bounds === 'unreadable') {
      throw new Error('The limits of this chat cannot be read.')
    }
    const verdict = limitVerdict(bounds, costMicros, await host.conversationJournal(sessionId))
    if ('status' in verdict) {
      return verdict
    }
    const lost =
      chat.state === 'ended' || verdict.lowered
        ? await savedConversationProblem(runtime, record)
        : null
    return lost ? refused('conversation_lost', lost) : verdict
  }

  /** An agent takes its allowance only when it starts, so one that still runs is ended first. */
  const lowerCostLimit = async (
    host: StructuredAgentSessionHost,
    sessionId: string,
    { costMicros }: AgentSessionLaunchBounds
  ): Promise<ContinueRefusal | null> => {
    if (!structuredSessionCloseSettled(sessionId)) {
      let isWorking = false
      // Someone may have written since the chat was seen idle, and their reply must not be cut off.
      const isIdle = () => {
        isWorking = host.currentWork(sessionId)?.working() === true
        return !isWorking
      }
      await host.close(sessionId, 'evict', isIdle).catch((error: unknown) => {
        if (!isWorking) {
          throw error
        }
      })
      if (isWorking) {
        return refused('not_ready', NOT_READY.working)
      }
    }
    const saved = await host.deps.store.transitionHandoff(sessionId, (record) => {
      const bounds = readAgentSessionLaunchBounds(record)
      // A start holds the lease before it reads its allowance, so none can run with the old one.
      return bounds &&
        bounds !== 'unreadable' &&
        agentSessionLeaseOwnerVerdict(record.lease) === 'exited'
        ? {
            ...record,
            launchBounds: {
              ...bounds,
              costMicros,
              askedCostMicros: bounds.askedCostMicros ?? bounds.costMicros
            }
          }
        : record
    })
    const bounds = readAgentSessionLaunchBounds(saved)
    return bounds && bounds !== 'unreadable' && bounds.costMicros === costMicros
      ? null
      : refused('not_ready', 'Quirky could not end the agent to lower its cost limit.')
  }

  const send = (
    host: StructuredAgentSessionHost,
    pluginKey: string,
    sessionId: string,
    clientOperationId: string,
    body: AgentJournalMessageItem
  ) =>
    host.send(
      { callerKey: `plugin-chat:${pluginKey}` },
      structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId,
        expectedRuntimeFence: host.deps.store.getRecord(sessionId)?.lease.runtimeFence ?? 1,
        body
      })
    )

  const run = async (
    params: SessionContinueChatParams,
    chat: StartedChat,
    admit: Parameters<SessionsPort['continueChat']>[2]
  ): Promise<SessionContinueChatResult> => {
    const { sessionId, projectKey, prompt, costMicros } = params
    const { pluginKey, workspaceId, hostId } = chat.row
    const key = operationKey(pluginKey, projectKey, params.operationId)
    const request = digest(JSON.stringify([sessionId, prompt, costMicros ?? null]))
    const recorded = await rows.get(key)
    if (recorded && recorded.request !== request) {
      return refused('operation_reused', 'This operation already sent another message.')
    }
    if (recorded) {
      const journal = await (await requireChatHost(runtime)).conversationJournal(sessionId)
      const sent = journal.submission(recorded.messageId)
      if (sent) {
        return {
          status: 'continued',
          sessionId,
          ...(sent.dispatchState === 'rejected' ? { promptDelivered: false as const } : {})
        }
      }
    }
    const body = SendBody.safeParse(structuredAgentSessionSendBody(prompt, []))
    if (!body.success) {
      return refused('continue_failed', 'The prompt is empty or too large for a chat.')
    }
    // An agent's command, such as /clear or /model, changes the chat instead of asking something.
    if (isSlashCommandDraft(prompt)) {
      return refused('continue_failed', "A prompt can't start with a slash.")
    }
    const denied = await admit({
      operationId: chat.operationId,
      projectKey,
      workspaceId,
      ...(hostId === 'local' ? {} : { hostId }),
      agent: chat.session.agent,
      prompt,
      ...(params.leaseId ? { leaseId: params.leaseId } : {})
    })
    if (denied) {
      return denied
    }
    const host = await requireChatHost(runtime)
    const ready = await readiness(host, params, chat)
    if ('status' in ready) {
      return ready
    }
    const refusal = ready.lowered && (await lowerCostLimit(host, sessionId, ready.lowered))
    if (refusal) {
      return refusal
    }
    const messageId = recorded?.messageId ?? mintAgentSessionOperationId(Date.now())
    await rows.set(key, { sessionId, messageId, request })
    const sent = await send(host, pluginKey, sessionId, messageId, body.data)
    if (sent.ok) {
      return { status: 'continued', sessionId }
    }
    if (sent.refusal.code === 'agent_session_operation_unknown') {
      throw new Error(`Send outcome unknown: ${sent.refusal.message}`)
    }
    await rows.delete(key)
    return refused('continue_failed', sent.refusal.message)
  }

  /** One message of a chat at a time, so a second call finds the first one's agent at work. */
  const continueChat: SessionsPort['continueChat'] = async (pluginKey, params, admit) => {
    const { sessionId, projectKey, operationId } = params
    const chat = await find(pluginKey, params)
    if (!chat) {
      return refused('not_found', 'No such chat.')
    }
    return inTurn(operationKey(pluginKey, projectKey, operationId), () =>
      inTurn(sessionId, () => run(params, chat, admit))
    )
  }

  return {
    find,
    messages,
    continueChat,
    /** Runs once no message is being sent in the chat, so none starts its agent again after a stop. */
    betweenMessages: inTurn
  }
}
