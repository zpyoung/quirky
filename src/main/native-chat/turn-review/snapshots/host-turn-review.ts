import type { StructuredAgentSessionHostDeps } from '../../agent-session-wire/structured-agent-session-host-types'
import { deferredStructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger'
import { hostTurnWorkspace } from './host-turn-workspace'
import { TurnReviewRecorder, type TurnReviewRecorderDeps } from './turn-review-recorder'
import { TurnTreeRetention } from './turn-tree-retention'

/** The recorder a host runs, its retained turns kept in the chat journal database. */
export function createHostTurnReview(
  deps: () => StructuredAgentSessionHostDeps,
  listActiveWriters: TurnReviewRecorderDeps['listActiveWriters']
): TurnReviewRecorder {
  const logger = deferredStructuredAgentSessionLogger(() => deps().logger)
  return new TurnReviewRecorder({
    provider: (sessionId) => deps().store.getRecord(sessionId)?.provider,
    workspace: (sessionId) => hostTurnWorkspace(deps(), sessionId),
    workspaceId: (sessionId) => deps().store.getRecord(sessionId)?.location.workspaceId,
    listActiveWriters,
    editorSavesDuring: (workspaceId, from, to) =>
      deps().editorSavesDuring?.(workspaceId, from, to) ?? [],
    retention: new TurnTreeRetention({
      database: () => deps().journalDatabase,
      chatExists: (sessionId) =>
        deps().store.getRecord(sessionId) !== null || deps().store.isSessionUnreadable(sessionId),
      logger
    }),
    logger,
    now: () => deps().now?.() ?? Date.now()
  })
}
