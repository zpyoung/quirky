import type { AgentJournalSnapshot } from '../../shared/agent-session-journal-types'
import { isRootAgentJournalItem } from '../../shared/agent-session-journal-producer'
import { readAgentJournalTurn } from '../../shared/agent-session-turn-record'
import { isLiveChildWork } from '../../shared/agent-status-child-work-liveness'
import type { AgentSessionStatusSummary } from '../../shared/agent-session-wire'
import type { SessionReadChatResult } from '../../shared/plugins/session-chats'
import { structuredAgentSessionLaunchPermission } from '../native-chat/agent-session-wire/structured-agent-session-launch-permission'
import { clearedInto } from '../runtime/orchestration/structured-session-lineage'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import { observeStructuredSession } from '../runtime/structured-worker-authority'
import { chatLaunchMessageId, isChatLaunch, type LaunchRow } from './plugin-session-launches'
import { requireChatHost } from './plugin-session-runtime'

type ReadChat = Extract<SessionReadChatResult, { found: true }>

const MICROS_PER_USD = 1_000_000

/** Never answers a question or starts the agent. */
export async function readPluginChat(
  runtime: QuirkyRuntimeService,
  launch: LaunchRow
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
    cost: chatCost(journal, state === 'idle' || state === 'ended'),
    hasOtherMessages:
      journal.submissions.some(
        ({ clientMessageId }) => clientMessageId !== chatLaunchMessageId(launch)
      ) ||
      clearedInto(record) !== null ||
      Boolean(record.dormantSegments?.length)
  }
}

function chatState(
  sessionId: string,
  status: AgentSessionStatusSummary | undefined,
  isWorking: boolean
): ReadChat['state'] {
  if (status?.status === 'attention') {
    return 'waiting'
  }
  if (isWorking || status?.status === 'working') {
    return status?.hostExecutionOwned && status.hostExecutionPhase !== 'starting'
      ? 'working'
      : 'starting'
  }
  if (observeStructuredSession(sessionId).status === 'exited') {
    return 'ended'
  }
  if (!status?.hostExecutionOwned) {
    return 'unverifiable'
  }
  // A monitor may run forever, so it doesn't count as work.
  return (status.children ?? []).some(
    (child) => child.membership === 'live' && child.kind !== 'monitor' && isLiveChildWork(child)
  )
    ? 'working'
    : 'idle'
}

/** Each turn records the chat's total so far; a lower total than before is a count that restarted. */
function chatCost(journal: AgentJournalSnapshot, isAtRest: boolean): ReadChat['cost'] {
  const turns = journal.items
    .filter(isRootAgentJournalItem)
    .flatMap(({ body }) => readAgentJournalTurn(body) ?? [])
  let usd = 0
  let before = 0
  let isKnown = false
  let isEstimated = false
  let isMissing = false
  for (const turn of turns) {
    const cost = turn.contextUsage?.sessionCost
    if (!cost || !Number.isFinite(cost.usd)) {
      isMissing = true
      continue
    }
    usd += cost.usd >= before ? cost.usd - before : cost.usd
    before = cost.usd
    isKnown = true
    isEstimated ||= 'quality' in cost && Boolean(cost.quality)
    // A turn cut short may hold only the total from before it was cut.
    isMissing ||= turn.state !== 'completed' && cost.capturedAt < (turn.completedAt ?? Infinity)
  }
  if (!isKnown) {
    return { micros: null, currency: null, quality: 'unavailable', isComplete: false }
  }
  return {
    micros: Math.round(usd * MICROS_PER_USD),
    currency: 'USD',
    quality: isEstimated ? 'estimated' : 'reported',
    isComplete:
      isAtRest &&
      !isMissing &&
      journal.submissions.every(({ dispatchState }) => dispatchState !== 'unknown')
  }
}
