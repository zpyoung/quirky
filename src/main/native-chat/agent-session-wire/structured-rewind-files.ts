// Restoring workspace files alongside a rewind, from the checkpoint taken before the target turn.

import type {
  AgentSessionRewindParams,
  AgentSessionRewindReason,
  AgentSessionRewindRecord,
  AgentSessionRewindResult
} from '../../../shared/agent-session-rewind'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { persistRewindRecord } from './structured-rewind-recovery'

type RewindFilesOutcome = Pick<
  AgentSessionRewindResult,
  'filesRestored' | 'filesRollbackIncomplete'
>

/** Why a rewind that asked for its files can't have them, checked before the provider is touched:
 *  no checkpoint, a busy workspace or a locked index. Null when it can, or files weren't asked for. */
export async function structuredRewindFilesRefusal(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  params: AgentSessionRewindParams
): Promise<AgentSessionRewindReason | null> {
  if (params.restoreFiles !== true) {
    return null
  }
  if (!context.rewindCheckpoints) {
    return 'unsupported'
  }
  return context.rewindCheckpoints.preflightRestoreForRewind(sessionId, params.itemId)
}

/** Records a rewind the provider refused, so the chat reads as not rewound. */
export async function persistRefusedStructuredRewind(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  fence: number,
  prepared: AgentSessionRewindRecord,
  reason: AgentSessionRewindReason
): Promise<void> {
  await persistRewindRecord(context.deps.store, sessionId, fence, {
    ...prepared,
    phase: 'refused',
    reason
  })
  const currentJournal = context.sessions.get(sessionId)?.journal
  if (currentJournal) {
    context.publish(sessionId, currentJournal)
  }
}

/** Restores the files once, in the live call, then drops the rewound messages' checkpoints. A
 *  target whose restore failed keeps its own so the rewind can be retried. */
async function restoreStructuredRewindFiles(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  itemId: string,
  operationId: string,
  restoreFiles: boolean
): Promise<RewindFilesOutcome> {
  const checkpoints = context.rewindCheckpoints
  if (!checkpoints) {
    return restoreFiles ? { filesRestored: false } : {}
  }
  const restored = restoreFiles
    ? await checkpoints.restoreForRewind(sessionId, itemId, operationId)
    : null
  await checkpoints.pruneRewound(sessionId, itemId, restored?.ok === false).catch(() => undefined)
  if (!restored) {
    return {}
  }
  return {
    filesRestored: restored.ok,
    ...(!restored.ok && restored.rollbackIncomplete === true
      ? { filesRollbackIncomplete: true }
      : {})
  }
}

/** Persists provider-succeeded, restores files when the rewind asked, and records the outcome
 *  before the journal is rebuilt, so recovery never restores them a second time. */
export async function finalizeStructuredRewindFiles(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  fence: number,
  prepared: AgentSessionRewindRecord
): Promise<RewindFilesOutcome> {
  const { store } = context.deps
  await persistRewindRecord(store, sessionId, fence, { ...prepared, phase: 'provider-succeeded' })
  const outcome = await restoreStructuredRewindFiles(
    context,
    sessionId,
    prepared.itemId,
    prepared.operationId,
    prepared.restoreFiles === true
  )
  if (outcome.filesRestored !== undefined) {
    await persistRewindRecord(store, sessionId, fence, {
      ...prepared,
      phase: 'provider-succeeded',
      ...outcome
    })
  }
  return outcome
}

/** A rewind into a fresh segment keeps no rewind record, so its files are restored after the cut. */
export function restoreFreshSegmentRewindFiles(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  params: AgentSessionRewindParams
): Promise<RewindFilesOutcome> {
  return restoreStructuredRewindFiles(
    context,
    sessionId,
    params.itemId,
    params.envelope.clientOperationId,
    params.restoreFiles === true
  )
}
