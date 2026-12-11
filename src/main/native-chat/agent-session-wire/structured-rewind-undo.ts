import { randomUUID } from 'node:crypto'
import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalCursor
} from '../../../shared/agent-session-journal-types'
import { isAgentSessionContextClear } from '../../../shared/agent-session-context-clear'
import { isRootAgentJournalItem } from '../../../shared/agent-session-journal-producer'
import type {
  AgentSessionRewindUndoParams,
  AgentSessionRewindUndoResult
} from '../../../shared/agent-session-rewind'
import type { AgentSessionPendingHandoff } from '../../../shared/agent-session-segment'
import { expireJournalRewindUndo } from '../agent-session-journal/journal-rewind-undo'
import { newSegmentId, restChat } from '../harness-switch/harness-switch-operation'
import { reopenUnderLiveAgent } from '../harness-switch/harness-switch-undo'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import { hostStructuredAgentSessionCurrentWork } from './structured-agent-session-host-current-work'
import { conversationCommandBlocked } from './structured-conversation-command-admission'
import { rewindInDoubt } from './structured-agent-session-send-preparation'
import { harnessSwitchHost } from './structured-rewind-segments'
import { rewindUndoMarkerIdentity } from './structured-rewind-redo'

export function undoStructuredAgentSessionRewind(
  context: StructuredAgentSessionMutationContext,
  attach: StructuredAgentSessionAttachContext,
  params: AgentSessionRewindUndoParams,
  allowFiles = true
): Promise<AgentSessionRewindUndoResult> {
  const { sessionId } = params
  return context.serialize<AgentSessionRewindUndoResult>(sessionId, async () => {
    const session = await context.openConversation(sessionId)
    const { store, adapter, agents } = context.deps
    const live = store.getRecord(sessionId)
    const undo = session?.journal.rewindUndo()
    if (!session || !live || !undo) {
      if (expireJournalRewindUndo(context.deps.journalDatabase, sessionId)) {
        drainRewindCheckpointDeletes(context)
      }
      return { ok: false, reason: 'undo-unavailable' }
    }
    if (rewindInDoubt(live)) {
      return { ok: false, reason: 'outcome-unknown' }
    }
    const previous = live.rewind?.operationId === undo.operationId ? live.rewind : undefined
    const filesRestored = undo.filesRestored ?? previous?.filesRestored === true
    if (!allowFiles && filesRestored) {
      return { ok: false, reason: 'unsupported' }
    }
    if (params.action === 'status') {
      return { ok: true, operationId: undo.operationId }
    }
    if (undo.operationId !== params.operationId) {
      return { ok: false, reason: 'stale-epoch' }
    }
    const { journal } = session
    if (
      conversationCommandBlocked(
        {
          sessionId,
          fence: live.lease.runtimeFence,
          journal,
          adapter,
          currentWork: () =>
            hostStructuredAgentSessionCurrentWork({ store, sessions: context.sessions }, sessionId)
        },
        live,
        { views: context.readChildWork(sessionId), open: context.childWorkOpen(sessionId) },
        'handover'
      )
    ) {
      return { ok: false, reason: 'busy' }
    }
    const archived = journal.readRewindUndoHistory(undo)
    if (!archived || !agents.registration(archived.record.provider)) {
      return { ok: false, reason: 'undo-unavailable' }
    }
    const host = harnessSwitchHost(context, attach)
    if (
      (await host.reconcileLeases(sessionId)) ||
      (await restChat(host, session, sessionId, false))
    ) {
      return { ok: false, reason: 'busy' }
    }
    const { record, items } = archived
    const segmentId = record.liveSegmentId ?? newSegmentId()
    const identity = rewindUndoMarkerIdentity(undo.operationId)
    const targetItemId = undo.targetItemId ?? previous?.itemId
    const redoTarget = targetItemId
      ? { itemId: targetItemId, restoreFiles: filesRestored }
      : undefined
    const clear = items.findLastIndex(({ body }) => isAgentSessionContextClear(body))
    const last = items.findLast(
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
    items.push({
      identity,
      body: {
        kind: 'switch',
        fromAgent: record.provider,
        toAgent: record.provider,
        fromSegmentId: segmentId,
        toSegmentId: segmentId,
        resumed: false,
        permission: null,
        origin: 'rewind',
        ...(redoTarget ? { rewindRedo: redoTarget } : {}),
        handoff: handoff
          ? { state: 'pending' }
          : { state: 'fresh-fallback', reason: 'not-resumable' }
      },
      ownerFence: 0,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    })
    let restoredCursor: AgentJournalCursor | undefined
    const commit = async () => {
      if (journal.rewindUndo()?.operationId !== undo.operationId) {
        throw new Error('The chat changed while undoing the rewind.')
      }
      const fence = store.getRecord(sessionId)!.lease.runtimeFence
      restoredCursor = await journal.replaceEpochItems('handle_forked', fence, items, () =>
        journal.consumeRewindUndo(
          store.conversationReceipts.undoRewind(sessionId, record, {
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
              contextOperationId: randomUUID()
            },
            pendingHandoff: handoff,
            now: context.now()
          })
        )
      )
    }
    if (filesRestored) {
      if (!context.rewindCheckpoints) {
        return { ok: false, reason: 'undo-unavailable' }
      }
      const result = await context.rewindCheckpoints.undoRewindFiles(sessionId, {
        operationId: undo.operationId,
        commit
      })
      if (!result.ok) {
        return {
          ok: false,
          reason: result.rollbackIncomplete ? 'file-rollback-incomplete' : result.reason
        }
      }
    } else {
      await commit()
    }
    drainRewindCheckpointDeletes(context)
    await reopenUnderLiveAgent(host, sessionId)
    host.publishStatus(sessionId)
    return {
      ok: true,
      operationId: undo.operationId,
      ...(redoTarget && restoredCursor
        ? {
            redo: {
              ...redoTarget,
              expectedEpoch: restoredCursor.epoch,
              redoOf: { operationId: undo.operationId, sequence: restoredCursor.sequence },
              fence: store.getRecord(sessionId)!.lease.runtimeFence
            }
          }
        : {})
    }
  })
}

function drainRewindCheckpointDeletes(context: StructuredAgentSessionMutationContext): void {
  void context.rewindCheckpoints?.drainDeletingCheckpoints().catch((error: unknown) => {
    context.deps.logger.warn('retiring rewind checkpoints failed', {
      scope: 'rewind-checkpoint-cleanup',
      error
    })
  })
}
