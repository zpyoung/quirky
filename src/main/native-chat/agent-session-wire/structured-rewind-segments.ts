import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { randomUUID } from 'node:crypto'
import {
  chatModelSupportsAutoMode,
  closestPermissionModeWithin,
  isAgentChatPermissionMode
} from '../../../shared/agent-chat-permission-mode'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session-journal-item-key'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session-provider-handle'
import { isAgentSessionContextClear } from '../../../shared/agent-session-context-clear'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemIdentity,
  type AgentJournalRenderItem
} from '../../../shared/agent-session-journal-types'
import type {
  AgentSessionDormantSegment,
  AgentSessionPendingHandoff
} from '../../../shared/agent-session-segment'
import {
  switchItemIdentity,
  type AgentJournalSwitchItem
} from '../../../shared/agent-session-switch-item'
import {
  carriedJournalItem,
  carriedSubmissionKeys
} from '../agent-session-journal/journal-carried-items'
import type { JournalReplacementItem } from '../agent-session-journal/journal-epoch-replacement'
import { isConversationalHandoffSend } from '../harness-switch/harness-switch-handoff-delivery'
import {
  newSegmentId,
  nextSwitchOrdinal,
  type HarnessSwitchHost
} from '../harness-switch/harness-switch-operation'
import { leaseReleasedAfterExit, reopenUnderLiveAgent } from '../harness-switch/harness-switch-undo'
import { savedCatalogModels } from '../harness-switch/harness-switch-target'
import { segmentOfItem } from '../harness-switch/segment-attribution'
import { structuredRewindCut, type StructuredRewindCut } from './structured-rewind-cut'
import { closeStructuredAgentSessionConversationUnderSerialize } from './structured-agent-session-host-lifetime'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-host-mutations'
import type { StructuredAgentSessionHostSession } from './structured-agent-session-host-types'

/** What a rewind needs of the host to move the chat between harnesses; the status feed's close
 *  hook is the one thing it cannot reach from here, so a re-publish after the reopen stands in. */
export function harnessSwitchHost(
  context: StructuredAgentSessionMutationContext,
  attachContext: StructuredAgentSessionAttachContext
): HarnessSwitchHost {
  return {
    deps: context.deps,
    sessions: context.sessions,
    now: context.now,
    serialize: context.serialize,
    open: context.openConversation,
    closeConversation: (sessionId) =>
      closeStructuredAgentSessionConversationUnderSerialize(
        { sessions: context.sessions, closeStatus: attachContext.publishStatus },
        sessionId
      ),
    stopAgent: context.stopAgent,
    reconcileLeases: attachContext.reconcileLeases,
    readChildWork: context.readChildWork,
    childWorkOpen: context.childWorkOpen,
    claimAgent: context.claimAgent,
    publishStatus: attachContext.publishStatus,
    answers: new Map()
  }
}

/** Puts the chat's segments back as a cross-segment rewind found them. */
export type SegmentRestore = () => Promise<void>

/** The switch row a fresh segment's journal cut carries; it is written with that cut, never ahead. */
export type RewindSwitchRow = { identity: AgentJournalItemIdentity; body: AgentJournalSwitchItem }

/**
 * Brings the record's segment fields back to `before`, with the agent stopped first so no live
 * process runs under a record that no longer names it. The journal is never touched: a rewind
 * writes it only in the cut that commits.
 */
function segmentRestore(host: HarnessSwitchHost, sessionId: string, before: AgentSessionRecord) {
  return async (): Promise<void> => {
    const { store, logger } = host.deps
    try {
      await host.stopAgent(sessionId, { cause: 'evict', resting: true })
      host.deps.adapter.acknowledgeSessionRelease?.(sessionId)
      if (!(await leaseReleasedAfterExit(host, sessionId))) {
        throw new Error('the agent has not released the chat')
      }
      await store.transitionHandoff(sessionId, (current) => {
        const {
          providerContextBoundary: _boundary,
          options: _options,
          permissionMode: _permissionMode,
          launchArgs: _launchArgs,
          pendingHandoff: _pendingHandoff,
          liveSegmentId: _liveSegmentId,
          dormantSegments: _dormantSegments,
          ...rest
        } = current
        return {
          ...rest,
          provider: before.provider,
          providerHandleChain: before.providerHandleChain,
          accountHome: before.accountHome,
          ...(before.providerContextBoundary
            ? { providerContextBoundary: before.providerContextBoundary }
            : {}),
          ...(before.options ? { options: before.options } : {}),
          ...(before.permissionMode === undefined ? {} : { permissionMode: before.permissionMode }),
          ...(before.launchArgs ? { launchArgs: before.launchArgs } : {}),
          ...(before.pendingHandoff ? { pendingHandoff: before.pendingHandoff } : {}),
          ...(before.liveSegmentId ? { liveSegmentId: before.liveSegmentId } : {}),
          ...(before.dormantSegments ? { dormantSegments: before.dormantSegments } : {}),
          lease: { ...current.lease, provenHandleLinkId: before.lease.provenHandleLinkId },
          updatedAt: host.now()
        }
      })
      await reopenUnderLiveAgent(host, sessionId)
      host.publishStatus(sessionId)
    } catch (error) {
      logger.warn('restoring the chat after a refused cross-segment rewind failed', {
        scope: 'rewind-segment-restore',
        sessionId,
        error
      })
    }
  }
}

/**
 * Drops `segmentIds` from the dormant segments of a chat whose live segment is the rewind target,
 * and with them the handoff owed for the history the rewind removes. No dropped segment stays
 * resumable. The answer undoes it.
 */
export async function discardDormantSegments(
  host: HarnessSwitchHost,
  sessionId: string,
  segmentIds: ReadonlySet<string>
): Promise<SegmentRestore> {
  const { store } = host.deps
  const before = store.getRecord(sessionId)!
  await store.transitionHandoff(sessionId, (record) => {
    const { pendingHandoff: _pendingHandoff, ...rest } = record
    return {
      ...rest,
      dormantSegments: (record.dormantSegments ?? []).filter(
        ({ segmentId }) => !segmentIds.has(segmentId)
      ),
      updatedAt: host.now()
    }
  })
  return segmentRestore(host, sessionId, before)
}

/** Makes `segment` the live segment, resumed or as a new one of the same id, with every later
 *  segment dropped, and reopens the journal under its agent. Answers the switch row's id, the row
 *  a fresh segment's cut must carry, and how to put the segments back: the journal is not written,
 *  so a cut that fails leaves it as it was. A failure part way restores the segments itself. */
export async function settleOnSegment(
  host: HarnessSwitchHost,
  session: StructuredAgentSessionHostSession,
  sessionId: string,
  input: {
    segment: AgentSessionDormantSegment
    stale: ReadonlySet<string>
    itemId: string
    native: boolean
    canInheritFullAccess: boolean
  }
): Promise<{ switchItemId: string; switchRow: RewindSwitchRow | null; restore: SegmentRestore }> {
  const restore = segmentRestore(host, sessionId, host.deps.store.getRecord(sessionId)!)
  try {
    return { ...(await moveToSegment(host, session, sessionId, input)), restore }
  } catch (error) {
    await restore()
    throw error
  }
}

async function moveToSegment(
  host: HarnessSwitchHost,
  session: StructuredAgentSessionHostSession,
  sessionId: string,
  input: {
    segment: AgentSessionDormantSegment
    stale: ReadonlySet<string>
    itemId: string
    native: boolean
    canInheritFullAccess: boolean
  }
): Promise<{ switchItemId: string; switchRow: RewindSwitchRow | null }> {
  const { segment, itemId, native } = input
  const { store } = host.deps
  const record = store.getRecord(sessionId)!
  const items = session.journal.snapshot().items
  const currentMode = isAgentChatPermissionMode(record.permissionMode)
    ? record.permissionMode
    : 'ask'
  const models = await savedCatalogModels(host, segment.provider)
  const landedMode = closestPermissionModeWithin(
    currentMode,
    segment.provider,
    undefined,
    chatModelSupportsAutoMode(models ?? [], segment.options?.model),
    input.canInheritFullAccess
  )
  const outgoingSegmentId = record.liveSegmentId ?? newSegmentId()
  const switchTo = (
    target: Parameters<typeof store.switchLiveSegment>[1]['target'],
    pendingHandoff: AgentSessionPendingHandoff | null
  ) =>
    store.switchLiveSegment(sessionId, {
      outgoingSegmentId,
      endedAfterItemId: null,
      discardOutgoing: true,
      target,
      pendingHandoff,
      now: host.now()
    })
  // Each hop drops the segment it leaves, so landing on the target ends with only it and the
  // segments that stay.
  const dropped = (record.dormantSegments ?? []).filter(
    ({ segmentId }) => segmentId !== segment.segmentId && input.stale.has(segmentId)
  )
  for (const { segmentId } of dropped) {
    await switchTo({ kind: 'resume', segmentId }, null)
  }
  const before = items.slice(
    0,
    items.findIndex((item) => item.itemId === itemId)
  )
  const until = before.findLast(
    (item) => isRootAgentJournalItem(item) && item.body.kind !== 'switch'
  )
  const identity = switchItemIdentity(nextSwitchOrdinal(session.journal))
  const switchItemId = agentJournalItemKey(identity)
  const handoff: AgentSessionPendingHandoff | null =
    native || !until
      ? null
      : {
          switchItemId,
          kind: 'full',
          sinceItemId: null,
          untilItemId: until.itemId,
          carriedPrompts: [],
          planDraft: null
        }
  await switchTo({ kind: 'resume', segmentId: segment.segmentId, permissionMode: landedMode }, null)
  let switchRow: RewindSwitchRow | null = null
  if (!native) {
    await switchTo(
      {
        kind: 'fresh',
        segmentId: segment.segmentId,
        provider: segment.provider,
        accountHome: segment.accountHome,
        ...(segment.options ? { options: segment.options } : {}),
        permissionMode: landedMode,
        contextOperationId: randomUUID()
      },
      handoff
    )
    // from and to are both the target's own harness: the turns kept ahead of this row were made
    // by it, and the discarded live harness is not part of the history that remains.
    switchRow = {
      identity,
      body: {
        kind: 'switch',
        fromAgent: segment.provider,
        toAgent: segment.provider,
        fromSegmentId: segment.segmentId,
        toSegmentId: segment.segmentId,
        resumed: false,
        permission: landedMode === currentMode ? null : { from: currentMode, to: landedMode },
        handoff: handoff
          ? { state: 'pending' }
          : { state: 'fresh-fallback', reason: 'not-resumable' },
        origin: 'rewind'
      }
    }
  }
  await reopenUnderLiveAgent(host, sessionId)
  host.publishStatus(sessionId)
  return { switchItemId, switchRow }
}

/** Whether the chat's provider conversation, cut at `itemId`, lacks earlier history that no handoff
 *  the chat still owes will bring. */
function cutLacksHistory(
  journal: AgentSessionJournal,
  record: AgentSessionRecord,
  itemId: string
): boolean {
  const { items, submissions } = journal.snapshot()
  const { providerKey, omitted } = carriedSubmissionKeys(submissions)
  const answeredInTurn = new Set(
    submissions.flatMap((entry) =>
      entry.answeredInTurn ? [agentJournalSubmissionKey(entry.clientMessageId)] : []
    )
  )
  // A message the provider neither named nor answered may never have reached it.
  const reached = (item: AgentJournalRenderItem) =>
    answeredInTurn.has(item.itemId) ||
    parseAgentJournalItemKey(providerKey(item.itemId))?.provider !== 'quirky'
  const couldCarry = (item: AgentJournalRenderItem) =>
    isRootAgentJournalItem(item) &&
    item.body.kind === 'message' &&
    isConversationalHandoffSend(item.body, undefined) &&
    reached(item)
  const isMessage = (item: AgentJournalRenderItem) =>
    isRootAgentJournalItem(item) && item.body.kind === 'message' && !omitted.has(item.itemId)
  const lacksHistory = (context: readonly AgentJournalRenderItem[]): boolean => {
    const start = context.findLastIndex(({ body }) => body.kind === 'switch')
    const row = context[start]
    // The record says whether the handoff is owed: a row whose handoff was dropped stays pending.
    if (row?.body.kind !== 'switch' || row.itemId === record.pendingHandoff?.switchItemId) {
      return false
    }
    const { handoff, resumed, toSegmentId } = row.body
    if (handoff.state === 'sent') {
      const { carriedBy } = handoff
      // With no carrier named, or one a rebuild left out, the first words sent carried it.
      const delivered = items.some((item) => item.itemId === carriedBy)
        ? context.some((item) => item.itemId === carriedBy && reached(item))
        : context.slice(start + 1).some(couldCarry)
      if (delivered) {
        return false
      }
    }
    const history = context.slice(0, start)
    const left = resumed
      ? history.findLastIndex(
          ({ body }) =>
            body.kind === 'switch' &&
            body.fromSegmentId === toSegmentId &&
            body.toSegmentId !== toSegmentId
        )
      : -1
    // A resumed conversation that missed nothing while away lacks only what it lacked when left.
    return left !== -1 && !history.slice(left).some(isMessage)
      ? lacksHistory(history.slice(0, left))
      : history.some(isMessage)
  }
  const before = items.slice(
    0,
    items.findIndex((item) => item.itemId === itemId)
  )
  return lacksHistory(
    before.slice(before.findLastIndex(({ body }) => isAgentSessionContextClear(body)) + 1)
  )
}

/**
 * Where the chat's own provider conversation cuts for a rewind to `itemId`. `outside`: that
 * conversation never held the target, as after an undone rewind moved the chat to a fresh one, or
 * would lack history from before it once cut (`cutLacksHistory`), so only another fresh start can
 * cut there. Null when the chat cannot be cut there at all.
 */
export function providerRewindCut(
  journal: AgentSessionJournal,
  record: AgentSessionRecord,
  itemId: string
): StructuredRewindCut | 'outside' | null {
  const { items, submissions } = journal.snapshot()
  const position = (id: string | undefined) => items.findIndex((item) => item.itemId === id)
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle
  // The provider has not been given what precedes a handoff the chat still owes it.
  const handedOver = position(record.pendingHandoff?.switchItemId) <= position(itemId)
  const cut =
    head && handedOver && !cutLacksHistory(journal, record, itemId)
      ? structuredRewindCut(journal, {
          itemId,
          provider: record.provider,
          nativeId: head.nativeId
        })
      : null
  if (cut) {
    return cut
  }
  // A send the provider has not named is still the current conversation's.
  const unnamed = submissions.some(
    (entry) => !entry.providerItemId && agentJournalSubmissionKey(entry.clientMessageId) === itemId
  )
  const root = items.some((item) => item.itemId === itemId && isRootAgentJournalItem(item))
  return root && !unnamed && segmentOfItem(items, record, itemId)?.live ? 'outside' : null
}

/**
 * The rows a rewind to `itemId` keeps when no provider session cuts them: everything before the
 * target (and before any /clear), the rows of kept turns that landed late, and the switch row that
 * founded the fresh segment. Null when a kept row cannot be carried.
 */
export function freshSegmentRewindKept(
  journal: AgentSessionJournal,
  itemId: string,
  switchRow: RewindSwitchRow
): JournalReplacementItem[] | null {
  const switchItemId = agentJournalItemKey(switchRow.identity)
  const { items, submissions } = journal.snapshot()
  const floor = journal.context.floor()
  const { providerKey, omitted } = carriedSubmissionKeys(submissions)
  const turnOf = (item: AgentJournalRenderItem) =>
    item.turnScope?.kind === 'turn' ? item.turnScope.turnItemId : undefined
  const boundary = items.findIndex((item) => item.itemId === itemId)
  const keptTurns = new Set(items.slice(0, boundary).flatMap((item) => turnOf(item) ?? []))
  const rows = items.filter((item, index) => {
    const turn = turnOf(item)
    return (
      (floor !== null && item.sequence <= floor.sequence) ||
      (!omitted.has(item.itemId) &&
        item.itemId !== switchItemId &&
        (index < boundary || (turn !== undefined && keptTurns.has(turn))))
    )
  })
  const kept: JournalReplacementItem[] = []
  for (const item of rows) {
    const body = journal.itemBody(item.itemId)
    const carried =
      body &&
      carriedJournalItem({ ...item, body }, journal.itemProvenance(item.itemId), providerKey)
    if (!carried) {
      return null
    }
    kept.push(carried)
  }
  return [
    ...kept,
    {
      identity: switchRow.identity,
      body: switchRow.body,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE,
      ownerFence: 0
    }
  ]
}
