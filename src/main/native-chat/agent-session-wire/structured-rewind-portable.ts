import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import { isAgentSessionContextClear } from '../../../shared/agent-session-context-clear'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type { AgentSessionRecord } from '../../../shared/agent-session-record'
import type {
  AgentSessionRewindParams,
  AgentSessionRewindResult
} from '../../../shared/agent-session-rewind'
import type { AgentSessionPendingHandoff } from '../../../shared/agent-session-segment'
import { switchItemIdentity } from '../../../shared/agent-session-switch-item'
import {
  newSegmentId,
  nextSwitchOrdinal,
  restChat
} from '../harness-switch/harness-switch-operation'
import type { JournalOperationReceipt } from '../agent-session-journal/journal-row-writer'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { AgentSessionTurnContext, TurnOutcome } from './structured-agent-session-turns'
import {
  restoreStructuredRewindFilesFirst,
  stageStructuredRewindUndo
} from './structured-rewind-files'
import { rewindRefusal } from './structured-rewind-refusal'
import { commitFreshRewindEpoch, rewindPositionMatches } from './structured-rewind-redo'
import {
  freshSegmentRewindKept,
  harnessSwitchHost,
  type RewindSwitchRow
} from './structured-rewind-segments'

// An adapter with no native rewind never receives a request to discard provider history.
// Retire its lease, then commit the new provider boundary and the retained journal together.
export async function rewindPortableStructuredAgentSession(input: {
  context: StructuredAgentSessionMutationContext
  attachContext: StructuredAgentSessionAttachContext
  ctx: AgentSessionTurnContext
  record: AgentSessionRecord
  original: AgentSessionRecord
  params: AgentSessionRewindParams
  callerKey: string
  writeReceipt: (receipt: JournalOperationReceipt) => JournalOperationReceipt
}): Promise<TurnOutcome<AgentSessionRewindResult>> {
  const { context, attachContext, ctx, record, params, callerKey, writeReceipt } = input
  const { sessionId, clientOperationId } = params.envelope
  const { store } = context.deps
  const { journal } = ctx
  const host = harnessSwitchHost(context, attachContext)
  if (await host.reconcileLeases(sessionId)) {
    return rewindRefusal('outcome-unknown')
  }
  const session = context.sessions.get(sessionId)
  if (!session || (await restChat(host, session, sessionId, false))) {
    return rewindRefusal('busy')
  }
  if (params.redoOf && !rewindPositionMatches(journal, params)) {
    return rewindRefusal('stale-epoch')
  }
  const segmentId = record.liveSegmentId ?? newSegmentId()
  const identity = switchItemIdentity(nextSwitchOrdinal(journal))
  const switchRow: RewindSwitchRow = {
    identity,
    body: {
      kind: 'switch',
      fromAgent: record.provider,
      toAgent: record.provider,
      fromSegmentId: segmentId,
      toSegmentId: segmentId,
      resumed: false,
      permission: null,
      handoff: { state: 'fresh-fallback', reason: 'not-resumable' },
      origin: 'rewind'
    }
  }
  const retained = freshSegmentRewindKept(journal, params.itemId, switchRow)
  if (!retained) {
    return rewindRefusal('invalid-target')
  }
  const clear = retained.findLastIndex(({ body }) => isAgentSessionContextClear(body))
  const last = retained.findLast(
    (item, index) => index > clear && isRootAgentJournalItem(item) && item.body.kind === 'message'
  )
  const handoff: AgentSessionPendingHandoff | null = last
    ? {
        switchItemId: agentJournalItemKey(identity),
        kind: 'full',
        sinceItemId: null,
        untilItemId: agentJournalItemKey(last.identity),
        carriedPrompts: [],
        planDraft: null
      }
    : null
  if (handoff) {
    switchRow.body.handoff = { state: 'pending' }
  }
  await stageStructuredRewindUndo(context, journal, input.original, params)
  const restored = await restoreStructuredRewindFilesFirst(context, journal, params)
  if (!restored.ok) {
    return rewindRefusal(restored.reason)
  }
  const fence = store.getRecord(sessionId)!.lease.runtimeFence
  const cursor = await commitFreshRewindEpoch(
    journal,
    params,
    fence,
    retained,
    (next) =>
      journal.confirmRewindUndo(
        clientOperationId,
        next,
        restored.files.filesRestored === true,
        writeReceipt(
          store.conversationReceipts.portableRewind(
            sessionId,
            {
              outgoingSegmentId: segmentId,
              endedAfterItemId: null,
              discardOutgoing: true,
              target: {
                kind: 'fresh',
                segmentId,
                provider: record.provider,
                accountHome: record.accountHome,
                ...(record.options ? { options: record.options } : {}),
                ...(record.permissionMode === undefined
                  ? {}
                  : { permissionMode: record.permissionMode }),
                contextOperationId: clientOperationId
              },
              pendingHandoff: handoff,
              now: context.now()
            },
            {
              callerKey,
              operationId: clientOperationId,
              outcome: {
                status: 'succeeded',
                sessionId,
                rewind: {
                  itemId: params.itemId,
                  epoch: next.epoch,
                  ...restored.files
                }
              }
            }
          )
        )
      ),
    restored.undo
  )
  if ('refusal' in cursor) {
    return cursor
  }
  context.publish(sessionId, journal)
  return { ok: true, value: { itemId: params.itemId, epoch: cursor.epoch, ...restored.files } }
}
