import { randomUUID } from 'node:crypto'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../shared/agent-session-journal-item-key'
import {
  agentJournalLinkageFields,
  isRootAgentJournalItem
} from '../../../../shared/agent-session-journal-producer'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../../shared/agent-session-journal-types'
import { agentSessionTranscriptRows } from '../../../../shared/agent-session-context-clear'
import type { AgentJournalForkItem } from '../../../../shared/agent-session-journal-v1-items'
import { isSettledBackgroundTaskState } from '../../../../shared/native-chat-background-task-row'
import { readAgentJournalTurn } from '../../../../shared/agent-session-turn-record'
import { openPointIdentity } from '../../../../shared/consult/consult-journal-items'
import type { StructuredAgentId } from '../../../../shared/agent-session-provider-handle'
import {
  isReadOnlyChat,
  isRestrictedAgentSession,
  readAgentSessionLaunchBounds,
  UNREADABLE_LAUNCH_BOUNDS,
  type AgentSessionLaunchBounds
} from '../../../../shared/agent-session-launch-bounds'
import type { AgentSessionRecord } from '../../../../shared/agent-session-record'
import type {
  AgentSessionDormantSegment,
  AgentSessionPendingHandoff
} from '../../../../shared/agent-session-segment'
import {
  switchItemIdentity,
  type AgentJournalSwitchItem
} from '../../../../shared/agent-session-switch-item'
import type { AgentSessionFoundingSeed } from '../../agent-session-reservation-admission'
import type { JournalReplacementItem } from '../../../native-chat/agent-session-journal/journal-epoch-replacement'
import { settledForFork } from '../../../native-chat/consult/consult-session-lifecycle-hooks'
import { cardSettledForFork } from '../../../native-chat/evidence-cards/forked-card'

export const FORK_ITEM_IDENTITY = { provider: 'quirky', clientMessageId: 'fork' } as const

/** A fork of a read-only chat is one too: whatever its agent read stays with tools that only read.
 *  Throws for bounds of a newer build, because nobody can say what they hold the chat to. */
export function heldForkSeed(
  source: AgentSessionRecord,
  accountHome: AgentSessionFoundingSeed['accountHome'],
  seed: AgentSessionFoundingSeed | undefined
): AgentSessionFoundingSeed | undefined {
  if (readAgentSessionLaunchBounds(source) === 'unreadable') {
    throw new Error(UNREADABLE_LAUNCH_BOUNDS)
  }
  const launchBounds: AgentSessionLaunchBounds = { v: 1, isIsolated: true, access: 'read-only' }
  if (isReadOnlyChat(source)) {
    return { accountHome, ...seed, launchBounds }
  }
  // A fork of a restricted chat stays restricted: no delivery route, self-contained folder only.
  const sourceBounds = readAgentSessionLaunchBounds(source)
  const restrictedBounds: AgentSessionLaunchBounds = {
    v: 1,
    isIsolated: true,
    access: 'restricted',
    ...(sourceBounds !== null && sourceBounds !== 'unreadable' && sourceBounds.disposablePath
      ? { disposablePath: sourceBounds.disposablePath }
      : {})
  }
  return isRestrictedAgentSession(source)
    ? { accountHome, ...seed, launchBounds: restrictedBounds }
    : seed
}

/** What a fresh start keeps of the person's words in the chat it made, unless they cleared it. */
export function askedBefore(items: readonly AgentJournalRenderItem[]): string[] | undefined {
  const opening = agentSessionTranscriptRows(items).find(({ body }) => body.kind === 'fork')?.body
  return opening?.kind === 'fork' ? opening.asked : undefined
}

export function forkOpeningItem(
  record: AgentSessionRecord,
  fromItemId: string | undefined,
  { asked, freshStart }: Pick<AgentJournalForkItem, 'asked' | 'freshStart'>
): JournalReplacementItem {
  const body: AgentJournalForkItem = {
    kind: 'fork',
    fromSessionId: record.sessionId,
    ...(fromItemId ? { fromItemId } : {}),
    ...(record.conversationName ? { fromTitle: record.conversationName } : {}),
    ...(freshStart ? { freshStart } : {}),
    ...(asked ? { asked } : {})
  }
  return {
    identity: FORK_ITEM_IDENTITY,
    body,
    observedAt: Date.now(),
    turnScope: AGENT_JOURNAL_THREAD_SCOPE,
    ownerFence: 0
  }
}

/** The rows of the history a seeded fork carries: everything up to the end of the turn `fromItemId`
 *  opens, in journal order. The source's own `fork` rows are left out, so the new chat's journal
 *  opens with the one that names its direct source. The switch rows stay, so each turn keeps the harness that made it, with
 *  `segmentOf` mapping their segment ids to the ones the new chat knows. */
function seededHistory(
  items: readonly AgentJournalRenderItem[],
  fromItemId: string | undefined,
  segmentOf: (segmentId: string) => string,
  frozenFor?: string
): { rows: JournalReplacementItem[]; lastItemId: string | null } {
  const from = fromItemId ? items.findIndex((item) => item.itemId === fromItemId) : -1
  let end = from === -1 ? items.length : from + 1
  const opensTurn = (item: AgentJournalRenderItem): boolean =>
    isRootAgentJournalItem(item) &&
    ((item.body.kind === 'message' && item.body.role === 'user') || item.body.kind === 'switch')
  while (from !== -1 && end < items.length && !opensTurn(items[end]!)) {
    end += 1
  }
  const kept = items
    .slice(0, end)
    .filter((item) => isRootAgentJournalItem(item) && item.body.kind !== 'fork')
  const rows: JournalReplacementItem[] = []
  let lastItemId: string | null = null
  for (const item of kept) {
    let identity = parseAgentJournalItemKey(item.itemId)
    if (!identity) {
      continue
    }
    let body = withoutSessionCost(cardSettledForFork(identity, settledForFork(item.body)))
    if (frozenFor) {
      const frozen = frozenBody(body)
      if (frozen === null) {
        continue
      }
      body = frozen
      if (body.kind === 'open-point') {
        const openPointId = `${body.openPointId}:fork:${frozenFor}`
        body = { ...body, openPointId }
        identity = openPointIdentity(openPointId)
      }
    }
    if (body.kind !== 'switch') {
      lastItemId = agentJournalItemKey(identity)
    }
    rows.push({
      identity,
      body:
        body.kind === 'switch'
          ? {
              ...body,
              fromSegmentId: segmentOf(body.fromSegmentId),
              toSegmentId: segmentOf(body.toSegmentId)
            }
          : body,
      observedAt: item.observedAt,
      ...(item.turnScope ? { turnScope: item.turnScope } : {}),
      ownerFence: 0,
      ...agentJournalLinkageFields(item)
    })
  }
  return { rows, lastItemId }
}

/** The source chat spent it; kept on the copy it would count for the new chat as well. */
function withoutSessionCost(body: AgentJournalRenderItem['body']): AgentJournalRenderItem['body'] {
  if (body.kind !== 'turn' || !body.contextUsage?.sessionCost) {
    return body
  }
  const { sessionCost: _sessionCost, ...contextUsage } = body.contextUsage
  return { ...body, contextUsage }
}

function frozenBody(body: AgentJournalRenderItem['body']): AgentJournalRenderItem['body'] | null {
  if (
    readAgentJournalTurn(body)?.state === 'running' ||
    (body.kind === 'tool-call' && body.state === 'running') ||
    (body.kind === 'test-result' && body.state === 'running') ||
    ((body.kind === 'approval' || body.kind === 'question') && body.resolution.state === 'pending')
  ) {
    return null
  }
  if (body.kind !== 'message') {
    return body
  }
  if (body.state === 'running') {
    return null
  }
  const blocks = body.blocks.filter(
    (block) =>
      block.type !== 'subagent' &&
      block.type !== 'subagent-group' &&
      !(block.type === 'background-task' && !isSettledBackgroundTaskState(block.state)) &&
      !(block.type === 'tool-call' && block.state === 'running')
  )
  return blocks.length === 0
    ? null
    : blocks.length === body.blocks.length
      ? body
      : { ...body, blocks }
}

/** The segments a seeded history names besides the one the new chat runs on, kept as records of
 *  who made those turns and with the account to fork them from. They carry no provider session, so
 *  none of them can be resumed. */
function carriedSegments(
  record: AgentSessionRecord,
  rows: readonly JournalReplacementItem[],
  sourceSegmentId: string | null
): AgentSessionDormantSegment[] {
  const named = new Set(
    rows.flatMap(({ body }) =>
      body.kind === 'switch' ? [body.fromSegmentId, body.toSegmentId] : []
    )
  )
  const known: AgentSessionDormantSegment[] = [
    ...(record.dormantSegments ?? []),
    ...(record.liveSegmentId
      ? [
          {
            segmentId: record.liveSegmentId,
            provider: record.provider,
            providerHandleChain: [],
            accountHome: record.accountHome,
            ...(record.options ? { options: record.options } : {}),
            ...(record.permissionMode ? { permissionMode: record.permissionMode } : {}),
            endedAtFence: 0,
            endedAfterItemId: null
          }
        ]
      : [])
  ]
  return known
    .filter(({ segmentId }) => named.has(segmentId) && segmentId !== sourceSegmentId)
    .map(({ segmentId, provider, accountHome, options, permissionMode }) => ({
      segmentId,
      provider,
      providerHandleChain: [],
      accountHome,
      ...(options ? { options } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      endedAtFence: 0,
      endedAfterItemId: null
    }))
}

/** The new chat's journal for a fork the harness cannot copy natively: the `fork` row, the history
 *  up to the fork point with its switch rows, and the switch row the first send's handoff is
 *  recorded on. `segmentId` is the source segment that made the fork point. */
export function seededFork(
  record: AgentSessionRecord,
  agent: StructuredAgentId,
  items: readonly AgentJournalRenderItem[],
  fromItemId: string | undefined,
  segmentId: string | null,
  frozenFor?: string,
  providerCopied?: true
): {
  openingItems: JournalReplacementItem[]
  pendingHandoff?: AgentSessionPendingHandoff
  liveSegmentId: string
  dormantSegments: AgentSessionDormantSegment[]
} {
  const sourceSegmentId = segmentId ?? record.liveSegmentId ?? null
  const opening = forkOpeningItem(record, fromItemId, { asked: askedBefore(items) })
  const liveSegmentId = `seg_${randomUUID()}`
  const history = seededHistory(
    items,
    fromItemId,
    (id) => (id === sourceSegmentId ? liveSegmentId : id),
    frozenFor
  )
  if (providerCopied) {
    return {
      openingItems: [opening, ...history.rows],
      liveSegmentId,
      dormantSegments: carriedSegments(record, history.rows, sourceSegmentId)
    }
  }
  const taken = new Set(history.rows.map((row) => agentJournalItemKey(row.identity)))
  let ordinal = 1
  while (taken.has(agentJournalItemKey(switchItemIdentity(ordinal)))) {
    ordinal += 1
  }
  const identity = switchItemIdentity(ordinal)
  const body: AgentJournalSwitchItem = {
    kind: 'switch',
    fromAgent: agent,
    toAgent: agent,
    fromSegmentId: liveSegmentId,
    toSegmentId: liveSegmentId,
    resumed: false,
    permission: null,
    handoff: history.lastItemId
      ? { state: 'pending' }
      : { state: 'fresh-fallback', reason: 'not-resumable' },
    origin: 'fork'
  }
  const owed = fromItemId ? undefined : record.pendingHandoff
  return {
    openingItems: [
      opening,
      ...history.rows,
      {
        identity,
        body,
        observedAt: Date.now(),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE,
        ownerFence: 0
      }
    ],
    ...(history.lastItemId
      ? {
          pendingHandoff: {
            switchItemId: agentJournalItemKey(identity),
            kind: 'full' as const,
            sinceItemId: null,
            untilItemId: history.lastItemId,
            carriedPrompts: owed?.carriedPrompts ?? [],
            planDraft: owed?.planDraft ?? null
          }
        }
      : {}),
    liveSegmentId,
    dormantSegments: carriedSegments(record, history.rows, sourceSegmentId)
  }
}
