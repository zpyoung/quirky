// The host's side of undoing Pi's edits: admit the request, refuse while the agent works, then show
// in the chat what changed, mark its checks out of date and leave the agent's note for the next send.

import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '../../../../shared/agent-session-journal-types'
import type { AgentSessionMutationResult } from '../../../../shared/agent-session-wire'
import {
  AGENT_SESSION_TURN_UNDO_METHOD,
  type AgentSessionTurnUndoParams,
  type AgentSessionTurnUndoPreviewParams
} from '../../../../shared/rpc-contract/structured-agent-session-turn-undo-params'
import { readTurnChangesReview } from '../../../../shared/turn-changes-review'
import type { TurnUndoPreview, TurnUndoResult } from '../../../../shared/turn-undo'
import type { EditVersions } from '../../../pi/harness-bridge/edit-versions'
import type { AgentSessionJournal } from '../../agent-session-journal/journal-store'
import { turnChangesIdentity } from '../../agent-session-timeline/turn-changes-item'
import { hostStructuredAgentSessionCurrentWork } from '../../agent-session-wire/structured-agent-session-host-current-work'
import type { StructuredAgentSessionCaller } from '../../agent-session-wire/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from '../../agent-session-wire/structured-agent-session-mutation-context'
import { AGENT_SESSION_NOT_ATTACHED } from '../../agent-session-wire/structured-agent-session-mutation-refusals'
import { structuredAgentSessionConversationFence } from '../../agent-session-wire/structured-agent-session-provider-child'
import type { StructuredAgentSessionRewindCheckpoints } from '../../checkpoints/rewind-checkpoint-host'
import { fileChangeStatusText, undoNoteId, type FileChangeNotes } from '../revert/file-change-notes'
import { hostTurnWorkspace } from '../snapshots/host-turn-workspace'
import { turnChangesWithUndo } from './turn-undo-card'
import type { StoredTurnUndo, TurnUndoRecords } from './turn-undo-records'
import { TurnUndos, type TurnUndoWorkspace } from './turn-undos'

export type HostTurnUndoDeps = {
  context: () => StructuredAgentSessionMutationContext
  checkpoints: () => Pick<
    StructuredAgentSessionRewindCheckpoints,
    'runWithWorkspaceRestoreFence' | 'listActiveWriters'
  >
  records: {
    editVersions: Pick<EditVersions, 'ofTurn'>
    turnUndos: TurnUndoRecords
    fileChangeNotes: FileChangeNotes
  }
  checkPlan: { refresh(sessionId: string): Promise<unknown> }
}

/** The files a turn's card says are undone; null when the card offers no undo. */
function undoneOnCard(body: AgentJournalItemBody | null | undefined): Set<string> | null {
  const review = body?.kind === 'turn-changes' ? readTurnChangesReview(body.review) : undefined
  return !review?.undo || review.viewOnly === 'expired'
    ? null
    : new Set(review.undo.files.flatMap(({ path, state }) => (state === 'undone' ? [path] : [])))
}

/** The chat's own line about an undo; null when the answer to the request said it all. */
function undoStatusText({ state, files, failure }: StoredTurnUndo): string | null {
  if (state === 'undone') {
    const named = (outcome: 'undone' | 'left-alone') =>
      files.flatMap((file) => (file.state === outcome ? [file.path] : []))
    return fileChangeStatusText('undone', named('undone'), named('left-alone'))
  }
  if (failure?.differs.length) {
    return fileChangeStatusText('left-by-failed-undo', failure.differs)
  }
  return failure?.reason === 'interrupted'
    ? "Quirky stopped while it was undoing Pi's edits. Every file is back to how it was, so nothing was undone."
    : null
}

export function createHostTurnUndo(host: HostTurnUndoDeps) {
  const { editVersions, turnUndos: records, fileChangeNotes } = host.records
  const deps = () => host.context().deps
  const cardId = (turnId: string) => agentJournalItemKey(turnChangesIdentity(turnId))

  const workspace = async (sessionId: string): Promise<TurnUndoWorkspace | null> => {
    const record = deps().store.getRecord(sessionId)
    const found = await hostTurnWorkspace(deps(), sessionId).catch(() => null)
    if (!record || !found) {
      return null
    }
    const { workspaceId } = record.location
    const { resolveWorkspacePath } = deps()
    const root = (await resolveWorkspacePath?.(workspaceId).catch(() => null)) ?? null
    return { id: workspaceId, folder: found.directory, root }
  }

  const undos = new TurnUndos({
    versions: editVersions,
    records,
    workspace,
    gateway: () => deps().unsavedText,
    fence: (...args) => host.checkpoints().runWithWorkspaceRestoreFence(...args),
    otherWriters: (...args) => host.checkpoints().listActiveWriters(...args),
    owe: ({ sessionId, operationId }, change, paths) => {
      if (paths.length > 0) {
        fileChangeNotes.add(sessionId, undoNoteId(change, operationId), paths)
      }
    },
    logger: { warn: (...args) => deps().logger.warn(...args) }
  })

  const working = (sessionId: string): boolean => {
    const { store } = deps()
    const { sessions } = host.context()
    return hostStructuredAgentSessionCurrentWork({ store, sessions }, sessionId)?.working() === true
  }

  const showOne = async (
    journal: AgentSessionJournal,
    fence: number,
    undo: StoredTurnUndo
  ): Promise<void> => {
    const itemId = cardId(undo.turnId)
    if (undo.state === 'undone') {
      await journal.appendResolvedItem(
        () => {
          const body = journal.itemBody(itemId)
          const next = body?.kind === 'turn-changes' ? turnChangesWithUndo(body, undo.files) : null
          return next ? { identity: turnChangesIdentity(undo.turnId), body: next } : null
        },
        { fence, turnScope: journal.item(itemId)?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    const text = undoStatusText(undo)
    if (text !== null) {
      await journal.appendItem(
        { provider: 'quirky', clientMessageId: `turn-undo:${undo.operationId}` },
        { kind: 'status', text },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
  }

  /** Shows every settled undo the chat does not show yet. The files are as they will stay, so one
   *  that can't be written now is logged and shown at the next opening. */
  const show = async (sessionId: string): Promise<void> => {
    const journal = host.context().sessions.get(sessionId)?.journal
    const { store, logger } = deps()
    if (!journal || store.readOnly) {
      return
    }
    const fence = structuredAgentSessionConversationFence(store, sessionId)
    for (const undo of records.untold(sessionId)) {
      try {
        await showOne(journal, fence, undo)
        records.markTold(undo.id)
      } catch (error) {
        logger.warn('showing an undo in its chat failed', { scope: 'turn-undo', sessionId, error })
        return
      }
      void host.checkPlan.refresh(sessionId).catch((error: unknown) => {
        logger.warn('checking the plan after an undo failed', {
          scope: 'turn-undo',
          sessionId,
          error
        })
      })
    }
  }

  return {
    settleInterrupted: () => undos.settleInterrupted(),

    async onOpened(sessionId: string): Promise<void> {
      try {
        await undos.settleInterrupted()
        await show(sessionId)
      } catch (error) {
        deps().logger.warn('reading a chat’s undos failed', {
          scope: 'turn-undo',
          sessionId,
          error
        })
      }
    },

    async preview({
      sessionId,
      turnId,
      paths
    }: AgentSessionTurnUndoPreviewParams): Promise<TurnUndoPreview> {
      const { journal } = await host.context().conversation(sessionId)
      const undone = undoneOnCard(journal.itemBody(cardId(turnId)))
      if (!undone) {
        return { ok: false, reason: 'gone' }
      }
      if (working(sessionId)) {
        return { ok: false, reason: 'busy' }
      }
      return undos.preview(sessionId, { turnId, undone, paths: paths ?? null })
    },

    undo(
      caller: StructuredAgentSessionCaller,
      { envelope, turnId, previewId }: AgentSessionTurnUndoParams
    ): Promise<AgentSessionMutationResult<TurnUndoResult>> {
      const { sessionId, clientOperationId: operationId } = envelope
      const context = host.context()
      return mutateStructuredAgentSession<TurnUndoResult>(
        context,
        caller,
        envelope,
        {
          method: AGENT_SESSION_TURN_UNDO_METHOD,
          fields: { turnId, previewId },
          // files and the journal are the host's to write, whoever owns the agent
          conversationWrite: true,
          run: async ({ journal }) => {
            const undone = undoneOnCard(journal.itemBody(cardId(turnId)))
            const value: TurnUndoResult = undone
              ? await undos.undo(sessionId, {
                  turnId,
                  previewId,
                  operationId,
                  undone,
                  working: () => working(sessionId)
                })
              : { ok: false, reason: 'gone' }
            await show(sessionId)
            return { ok: true, value }
          },
          // Every undo that touched a file left a row, so one without a row may run.
          replay: () => undos.answerOf(sessionId, operationId),
          rerunWhenReplayMissing: () => true,
          recoverUnknownFromDurableState: true
        },
        async () => {
          if (!(await context.openConversation(sessionId))) {
            return { ok: false, refusal: AGENT_SESSION_NOT_ATTACHED }
          }
          await undos.settleInterrupted()
          return { ok: true }
        }
      )
    }
  }
}
