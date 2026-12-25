// The observer a host runs: the workspace is the directory the session's agent launches in, and rows
// are stamped with the conversation's current fence.

import type { EditVersions } from '../../pi/harness-bridge/edit-versions'
import { ChatReviewCards } from '../agent-session-timeline/chat-review-cards'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import type { TurnReviewRecorder } from '../turn-review/snapshots/turn-review-recorder'
import { createReviewWithUndo } from '../turn-review/undo/turn-undo-card'
import type { StructuredAgentSessionHostDeps } from './structured-agent-session-host-types'
import { structuredAgentSessionConversationFence } from './structured-agent-session-provider-child'
import { StructuredAgentSessionTurnObserver } from './structured-agent-session-turn-observer'
import { getHostTurnObserverListener } from './turn-observer-listener'

export function createHostTurnObserver(
  deps: () => Pick<StructuredAgentSessionHostDeps, 'store' | 'resolveWorkspacePath' | 'logger'>,
  review: Pick<TurnReviewRecorder, 'turnOpened' | 'retain'>,
  editVersions: Pick<EditVersions, 'ofTurn'>
): StructuredAgentSessionTurnObserver {
  return new StructuredAgentSessionTurnObserver({
    review,
    withUndo: createReviewWithUndo(editVersions, () => deps().logger),
    workspace: (sessionId) => hostTurnWorkspace(deps(), sessionId),
    fence: (sessionId) => structuredAgentSessionConversationFence(deps().store, sessionId),
    canWrite: () => !deps().store.readOnly,
    reviewCards: new ChatReviewCards(),
    get logger() {
      return deps().logger
    },
    get turnListener() {
      return getHostTurnObserverListener()
    }
  })
}
