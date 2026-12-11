import { agentJournalItemKey } from '../../../shared/agent-session-journal-item-key'
import type {
  AgentJournalCursor,
  AgentJournalItemIdentity
} from '../../../shared/agent-session-journal-types'
import type { AgentSessionRewindParams } from '../../../shared/agent-session-rewind'
import type { JournalReplacementItem } from '../agent-session-journal/journal-epoch-replacement'
import type { JournalOperationReceipt } from '../agent-session-journal/journal-row-writer'
import type { AgentSessionJournal } from '../agent-session-journal/journal-store'
import { rewindRefusal } from './structured-rewind-refusal'

export function rewindUndoMarkerIdentity(operationId: string): AgentJournalItemIdentity {
  return { provider: 'quirky', clientMessageId: `rewind-undo:${operationId}` }
}

export function rewindPositionMatches(
  journal: AgentSessionJournal,
  params: AgentSessionRewindParams
): boolean {
  const cursor = journal.cursor()
  if (cursor.epoch !== params.expectedEpoch) {
    return false
  }
  if (!params.redoOf) {
    return true
  }
  if (cursor.sequence !== params.redoOf.sequence) {
    return false
  }
  const marker = journal.itemBody(
    agentJournalItemKey(rewindUndoMarkerIdentity(params.redoOf.operationId))
  )
  return (
    marker?.kind === 'switch' &&
    marker.rewindRedo?.itemId === params.itemId &&
    marker.rewindRedo.restoreFiles === (params.restoreFiles === true)
  )
}

class StaleRedoError extends Error {}

/** Check a redo in the journal's transaction lane; a late commit must not discard newer work. */
export async function commitFreshRewindEpoch(
  journal: AgentSessionJournal,
  params: AgentSessionRewindParams,
  fence: number,
  items: readonly JournalReplacementItem[],
  receipt: (cursor: AgentJournalCursor) => JournalOperationReceipt,
  restoreFilesOnFailure: () => Promise<boolean>
): Promise<AgentJournalCursor | ReturnType<typeof rewindRefusal>> {
  try {
    return await journal.replaceEpochItems('handle_forked', fence, items, (next) => {
      if (params.redoOf && !rewindPositionMatches(journal, params)) {
        throw new StaleRedoError()
      }
      return receipt(next)
    })
  } catch (error) {
    const filesReturned = await restoreFilesOnFailure()
    if (!(error instanceof StaleRedoError)) {
      throw error
    }
    if (!filesReturned) {
      return rewindRefusal('file-rollback-incomplete')
    }
    await journal.discardStagedRewindUndo(params.envelope.clientOperationId)
    return rewindRefusal('stale-epoch')
  }
}
