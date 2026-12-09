// Restoring workspace files alongside a rewind, from the checkpoint taken before the target turn.

import type {
  AgentSessionRewindParams,
  AgentSessionRewindReason,
  AgentSessionRewindRecord,
  AgentSessionRewindResult
} from '../../../shared/agent-session-rewind'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import { persistRewindRecord } from './structured-rewind-recovery'

type RewindFilesOutcome = Pick<AgentSessionRewindResult, 'filesRestored'>

/** Records a rewind the provider refused, so the chat reads as not rewound. */
async function persistRefusedStructuredRewind(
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

/** Restores the files before the rewind touches the agent, so a failed restore (no checkpoint, a
 *  busy workspace, a moved HEAD, a locked index) refuses with the chat untouched and the user can
 *  try again. The restore snapshots the workspace first, which an undo puts back. */
export async function restoreStructuredRewindFilesFirst(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  params: AgentSessionRewindParams
): Promise<
  | { ok: true; files: RewindFilesOutcome; undo: () => Promise<void> }
  | { ok: false; reason: AgentSessionRewindReason }
> {
  const operationId = params.envelope.clientOperationId
  if (params.restoreFiles !== true) {
    return { ok: true, files: {}, undo: async () => {} }
  }
  const checkpoints = context.rewindCheckpoints
  if (!checkpoints) {
    return { ok: false, reason: 'unsupported' }
  }
  const restored = await checkpoints.restoreForRewind(sessionId, params.itemId, operationId)
  if (restored.ok) {
    return {
      ok: true,
      files: { filesRestored: true },
      undo: () => undoStructuredRewindFiles(context, sessionId, { filesRestored: true })
    }
  }
  return {
    ok: false,
    reason: restored.rollbackIncomplete === true ? 'file-rollback-incomplete' : restored.reason
  }
}

/** A rewind whose files were restored but whose chat did not rewind puts the files back. */
async function undoStructuredRewindFiles(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  rewind: Pick<AgentSessionRewindRecord, 'filesRestored'>
): Promise<void> {
  if (rewind.filesRestored !== true || !context.rewindCheckpoints) {
    return
  }
  const undone = await context.rewindCheckpoints
    .undoRewindFiles(sessionId)
    .catch(() => ({ ok: false as const, reason: 'file-restore-failed' as const }))
  if (!undone.ok) {
    context.deps.logger.warn('putting back the files of a refused rewind failed', {
      scope: 'rewind-checkpoint-undo',
      sessionId,
      reason: undone.reason
    })
  }
}

/** Settles a prepared rewind once its provider answered: a refusal puts the files back and is
 *  recorded (one in doubt is left to recovery); a success is recorded and drops the checkpoints
 *  of the turns it removed. The refusal's reason, or null. */
export async function settleStructuredRewindProvider(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  fence: number,
  prepared: AgentSessionRewindRecord,
  provider: { ok: true } | { ok: false; reason: AgentSessionRewindReason }
): Promise<AgentSessionRewindReason | null> {
  if (!provider.ok) {
    if (provider.reason !== 'outcome-unknown') {
      await undoStructuredRewindFiles(context, sessionId, prepared)
      await persistRefusedStructuredRewind(context, sessionId, fence, prepared, provider.reason)
    }
    return provider.reason
  }
  await persistRewindRecord(context.deps.store, sessionId, fence, {
    ...prepared,
    phase: 'provider-succeeded'
  })
  await pruneStructuredRewoundCheckpoints(context, sessionId, prepared.itemId)
  return null
}

/** Drops the checkpoints of the turns a committed rewind removed. */
export async function pruneStructuredRewoundCheckpoints(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  itemId: string
): Promise<void> {
  await context.rewindCheckpoints?.pruneRewound(sessionId, itemId).catch(() => undefined)
}
