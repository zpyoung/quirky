// The host's side of one revert: admit the request, refuse what cannot be reverted, keep sends
// out of the workspace while files change, then record it and owe the agent a note.

import { agentJournalItemKey } from '../../../../shared/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session-journal-types'
import type { AgentSessionMutationResult } from '../../../../shared/agent-session-wire'
import {
  AGENT_SESSION_TURN_REVERT_METHOD,
  type AgentSessionTurnRevertParams
} from '../../../../shared/rpc-contract/structured-agent-session-turn-revert-params'
import {
  readTurnChangesReview,
  type TurnRevertResult
} from '../../../../shared/turn-changes-review'
import {
  turnChangesIdentity,
  turnChangesWithReverted
} from '../../agent-session-timeline/turn-changes-item'
import { contextStructuredAgentSessionCurrentWork } from '../../agent-session-wire/structured-agent-session-current-work'
import type { StructuredAgentSessionCaller } from '../../agent-session-wire/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from '../../agent-session-wire/structured-agent-session-mutation-context'
import { AGENT_SESSION_NOT_ATTACHED } from '../../agent-session-wire/structured-agent-session-mutation-refusals'
import type { AgentSessionTurnContext } from '../../agent-session-wire/structured-agent-session-turns'
import type { StructuredAgentSessionRewindCheckpoints } from '../../checkpoints/rewind-checkpoint-host'
import type { TurnReviewRecorder } from '../snapshots/turn-review-recorder'
import { fileChangeStatusText, type FileChangeNotes } from './file-change-notes'
import { revertTurnFiles, type TurnRevertFilesResult } from './turn-revert-files'

export type HostTurnRevertDeps = {
  context: () => StructuredAgentSessionMutationContext
  turnReview: Pick<TurnReviewRecorder, 'readRetainedTurnTrees'>
  restoreFence: () => StructuredAgentSessionRewindCheckpoints['runWithWorkspaceRestoreFence']
  notes: FileChangeNotes
  checkPlan: { refresh(sessionId: string): Promise<unknown> }
}

// enough for any retry still in flight; an older one is told its result is no longer known
const ANSWERS_KEPT = 200

type Revert = Pick<AgentSessionTurnRevertParams, 'turnId' | 'targets'> & { operationId: string }

export function createHostTurnRevert(host: HostTurnRevertDeps) {
  const answers = new Map<string, TurnRevertResult>()
  return (
    caller: StructuredAgentSessionCaller,
    { envelope, turnId, targets }: AgentSessionTurnRevertParams
  ): Promise<AgentSessionMutationResult<TurnRevertResult>> => {
    const { sessionId, clientOperationId: operationId } = envelope
    const key = `${caller.callerKey}\0${operationId}`
    const context = host.context()
    return mutateStructuredAgentSession<TurnRevertResult>(
      context,
      caller,
      envelope,
      {
        method: AGENT_SESSION_TURN_REVERT_METHOD,
        fields: { turnId, targets },
        // files and the journal are the host's to write, whoever owns the agent
        conversationWrite: true,
        run: async (ctx) => {
          const value = await revert(host, ctx, { turnId, targets, operationId })
          answers.set(key, value)
          for (const oldest of [...answers.keys()].slice(0, -ANSWERS_KEPT)) {
            answers.delete(oldest)
          }
          return { ok: true, value }
        },
        replay: () => answers.get(key) ?? null
      },
      async () =>
        (await context.openConversation(sessionId))
          ? { ok: true }
          : { ok: false, refusal: AGENT_SESSION_NOT_ATTACHED }
    )
  }
}

const refused = (reason: 'gone' | 'view-only' | 'busy'): TurnRevertResult => ({ ok: false, reason })

async function revert(
  host: HostTurnRevertDeps,
  ctx: AgentSessionTurnContext,
  request: Revert
): Promise<TurnRevertResult> {
  const { sessionId, journal } = ctx
  const { deps } = host.context()
  const itemId = agentJournalItemKey(turnChangesIdentity(request.turnId))
  const item = journal.itemBody(itemId)
  if (item?.kind !== 'turn-changes') {
    return refused('gone')
  }
  const review = readTurnChangesReview(item.review)
  if (review?.viewOnly === 'expired') {
    return refused('gone')
  }
  if (!review || review.viewOnly) {
    return refused('view-only')
  }
  const working = () => contextStructuredAgentSessionCurrentWork(ctx).working()
  if (working()) {
    return refused('busy')
  }
  const trees = await host.turnReview.readRetainedTurnTrees(sessionId, request.turnId)
  const record = deps.store.getRecord(sessionId)
  if (!trees.ok || !record) {
    return refused('gone')
  }
  const gateway = deps.unsavedText
  // without a way to ask the windows, writing could lose what one of them holds
  if (!gateway) {
    return refused('view-only')
  }
  const { workspaceId } = record.location
  const workspaceRoot = (await deps.resolveWorkspacePath?.(workspaceId).catch(() => null)) ?? null
  return host.restoreFence()(sessionId, trees.folder, async () => {
    if (working()) {
      return refused('busy')
    }
    const result = await revertTurnFiles(
      { gateway, workspaceId, workspaceRoot, logger: deps.logger },
      { ...trees, files: item.files },
      request.targets,
      new Set(review.reverted)
    )
    await recordOnCard(ctx, itemId, request.turnId, result)
    const changed = result.ok ? result.written : result.differs
    if (changed.length > 0) {
      await noteForAgent(host, ctx, request.operationId, result.ok, changed)
      void host.checkPlan.refresh(sessionId).catch((error: unknown) => {
        deps.logger.warn('checking the plan after a revert failed', {
          scope: 'turn-revert',
          sessionId,
          error
        })
      })
    }
    return result.ok ? { ok: true, files: result.files } : result
  })
}

/** The files are already changed, so a failed write here is logged and the answer stands. */
async function recordOnCard(
  ctx: AgentSessionTurnContext,
  itemId: string,
  turnId: string,
  result: TurnRevertFilesResult
): Promise<void> {
  if (!result.ok || result.record.length === 0) {
    return
  }
  try {
    // read at the write's own turn, so a card marked expired meanwhile stays marked
    await ctx.journal.appendResolvedItem(
      () => {
        const current = ctx.journal.itemBody(itemId)
        return current?.kind === 'turn-changes'
          ? {
              identity: turnChangesIdentity(turnId),
              body: turnChangesWithReverted(current, result.record)
            }
          : null
      },
      {
        fence: ctx.fence,
        turnScope: ctx.journal.item(itemId)?.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE
      }
    )
  } catch (error) {
    ctx.logger.warn('recording a revert on its card failed', {
      scope: 'turn-revert',
      sessionId: ctx.sessionId,
      error
    })
  }
}

async function noteForAgent(
  host: HostTurnRevertDeps,
  ctx: AgentSessionTurnContext,
  operationId: string,
  reverted: boolean,
  names: string[]
): Promise<void> {
  const warn = (message: string) => (error: unknown) =>
    ctx.logger.warn(message, { scope: 'turn-revert', sessionId: ctx.sessionId, error })
  try {
    host.notes.add(ctx.sessionId, operationId, names)
  } catch (error) {
    warn('keeping the note about reverted files failed')(error)
    return
  }
  await ctx.journal
    .appendItem(
      { provider: 'quirky', clientMessageId: `file-change-note:${operationId}` },
      {
        kind: 'status',
        text: fileChangeStatusText(reverted ? 'reverted' : 'left-by-failed-revert', names)
      },
      { fence: ctx.fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    .catch(warn('showing the note about reverted files failed'))
}
