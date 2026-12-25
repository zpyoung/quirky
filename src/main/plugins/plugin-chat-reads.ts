import type { AgentJournalSnapshot } from '../../shared/agent-session-journal-types'
import { finalReply, turnItems } from '../../shared/agent-journal-turn-reply'
import { readAgentSessionLaunchBounds } from '../../shared/agent-session-launch-bounds'
import type { AgentSessionRecord } from '../../shared/agent-session-record'
import { agentSessionSpend, type AgentSessionSpend } from '../../shared/agent-session-spend'
import { leavesWorkRunning } from '../../shared/agent-status-child-work-liveness'
import type { AgentSessionStatusSummary } from '../../shared/agent-session-wire'
import {
  MAX_CHAT_REPLY_BYTES,
  type SessionReadChatResult,
  type SessionReadReplyResult
} from '../../shared/plugins/session-chats'
import { utf8Head } from '../native-chat/agent-session-journal/journal-payload-bounds'
import { structuredAgentSessionLaunchPermission } from '../native-chat/agent-session-wire/structured-agent-session-launch-permission'
import { clearedInto } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { observeStructuredSession } from '../runtime/structured-worker-authority'
import { newestTurn, undeliveredMessage } from './plugin-chat-turns'
import { isChatLaunch, type LaunchRow } from './plugin-session-launches'
import { requireChatHost } from './plugin-session-runtime'

type ReadChat = Extract<SessionReadChatResult, { found: true }>
type Reply = Extract<SessionReadReplyResult, { found: true }>['reply']

const MICROS_PER_USD = 1_000_000

/** Never answers a question or starts the agent. */
export async function readPluginChat(
  runtime: QuirkyRuntimeService,
  launch: LaunchRow,
  /** The operation behind each message the plugin sent. */
  messages: ReadonlyMap<string, string>
): Promise<SessionReadChatResult> {
  const { session } = launch
  if (!session || !isChatLaunch(launch)) {
    return { found: false }
  }
  const host = await requireChatHost(runtime)
  const { store } = host.deps
  const { sessionId } = session
  if (store.isSessionUnreadable(sessionId)) {
    throw new Error('This chat cannot be read.')
  }
  if (!store.getRecord(sessionId)) {
    return { found: false }
  }
  // Opening the conversation is what gives the host a status for it after a restart.
  const isWorking = await host.isWorking(sessionId)
  const journal = await host.journalSnapshot(sessionId)
  const status = host.readStatusSummary(sessionId)
  const record = store.getRecord(sessionId)
  if (!record) {
    return { found: false }
  }
  const state = chatState(sessionId, status, isWorking)
  const cost = chatCost(
    agentSessionSpend(journal.items),
    journal,
    !isWorking && ['idle', 'waiting', 'ended'].includes(state)
  )
  return {
    found: true,
    state,
    agentEnded: state === 'ended',
    startedAt: session.startedAt,
    endedAt:
      state === 'ended' && record.lease.deathEvidence
        ? new Date(record.lease.deathEvidence.observedAt).toISOString()
        : null,
    model: status?.model ?? record.options?.model ?? session.model,
    permissionMode:
      (await structuredAgentSessionLaunchPermission(host.deps, record)) ?? 'agent-default',
    cost,
    limits: chatLimits(record, cost),
    ...chatRefusal(record),
    newestTurn: newestTurn(journal, messages)?.facts ?? null,
    undelivered: undeliveredMessage(journal, messages),
    hasOtherMessages:
      journal.submissions.some(({ clientMessageId }) => !messages.has(clientMessageId)) ||
      clearedInto(record) !== null ||
      Boolean(record.dormantSegments?.length)
  }
}

/** What the agent wrote last in its newest turn, once that turn is over. Never starts the agent. */
export async function readPluginChatReply(
  runtime: QuirkyRuntimeService,
  { session }: LaunchRow,
  messages: ReadonlyMap<string, string>
): Promise<SessionReadReplyResult> {
  const host = await requireChatHost(runtime)
  const { store } = host.deps
  if (!session) {
    return { found: false }
  }
  const { sessionId } = session
  if (store.isSessionUnreadable(sessionId)) {
    throw new Error('This chat cannot be read.')
  }
  const record = store.getRecord(sessionId)
  if (!record) {
    return { found: false }
  }
  if (chatRefusal(record).refusal || (await host.isWorking(sessionId))) {
    return { found: true, reply: null }
  }
  return { found: true, reply: finishedReply(await host.journalSnapshot(sessionId), messages) }
}

function finishedReply(
  journal: AgentJournalSnapshot,
  messages: ReadonlyMap<string, string>
): Reply {
  const turn = newestTurn(journal, messages)
  if (!turn || turn.facts.outcome === 'running') {
    return null
  }
  const written = finalReply(turnItems(journal.items, turn.itemId))
  if (!written) {
    return null
  }
  const { outcome, ...facts } = turn.facts
  const isCut = Buffer.byteLength(written, 'utf8') > MAX_CHAT_REPLY_BYTES
  return {
    ...facts,
    outcome,
    text: isCut ? utf8Head(written, MAX_CHAT_REPLY_BYTES) : written,
    isComplete: !isCut && outcome !== 'failed' && outcome !== 'interrupted'
  }
}

function chatState(
  sessionId: string,
  status: AgentSessionStatusSummary | undefined,
  isWorking: boolean
): ReadChat['state'] {
  // A last reply that asks something keeps asking after its agent is gone.
  if (!isWorking && observeStructuredSession(sessionId).status === 'exited') {
    return 'ended'
  }
  if (status?.status === 'attention' && status.hostExecutionOwned) {
    return 'waiting'
  }
  if (isWorking || status?.status === 'working') {
    return status?.hostExecutionOwned && status.hostExecutionPhase !== 'starting'
      ? 'working'
      : 'starting'
  }
  if (!status?.hostExecutionOwned) {
    return 'unverifiable'
  }
  return leavesWorkRunning(status.children) ? 'working' : 'idle'
}

function chatCost(
  spend: AgentSessionSpend,
  { submissions }: AgentJournalSnapshot,
  isAtRest: boolean
): ReadChat['cost'] {
  if (!spend.isKnown) {
    return { micros: null, currency: null, quality: 'unavailable', isComplete: false }
  }
  return {
    micros: Math.round(spend.usd * MICROS_PER_USD),
    currency: 'USD',
    quality: spend.isEstimated ? 'estimated' : 'reported',
    isComplete:
      isAtRest &&
      !spend.isMissing &&
      submissions.every(({ dispatchState }) => dispatchState !== 'unknown')
  }
}

function chatRefusal(record: AgentSessionRecord): Pick<ReadChat, 'refusal'> {
  const bounds = readAgentSessionLaunchBounds(record)
  return bounds !== 'unreadable' && bounds?.toolsProblem
    ? { refusal: { code: 'access_unsupported', reason: bounds.toolsProblem } }
    : {}
}

function chatLimits(record: AgentSessionRecord, cost: ReadChat['cost']): ReadChat['limits'] {
  const bounds = readAgentSessionLaunchBounds(record)
  if (bounds === 'unreadable') {
    throw new Error('The limits of this chat cannot be read.')
  }
  const { costMicros = null, deadlineAt = null, endedBy = null } = bounds ?? {}
  if (costMicros === null && deadlineAt === null) {
    return null
  }
  return {
    costMicros,
    costEnforcement: costMicros === null ? 'none' : 'between-replies',
    deadlineAt,
    endedBy,
    overrunMicros:
      costMicros === null || cost.micros === null || !cost.isComplete
        ? null
        : Math.max(0, cost.micros - costMicros)
  }
}
