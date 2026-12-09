// The host's half of a brainstorm: where a chat's workspace and scratch folder are, how its
// journal is reached, and the host operations a hand-off or a resume needs. Named as a surface so
// the model never imports the host class.

import { nativeChatScratchFolderFor } from '../native-chat-scratch-folder'
import { getProfileUserDataPath } from '../../quirky-profiles/profile-storage-paths'
import { resolveAgentSessionLaunchDirectory } from '../../runtime/agent-session-launch-directory'
import type { StructuredAgentTurnHost } from '../../runtime/orchestration/send-agent-turn'
import { structuredAgentSessionConversationFence } from '../agent-session-wire/structured-agent-session-provider-child'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/structured-agent-session-host-types'
import type { StructuredAgentSessionTurnCompletionSubscriber } from '../agent-session-wire/structured-agent-session-turn-completion-feed'
import { detectQuirkSkills } from './brainstorm-hand-off'
import type { BrainstormAgentLaunch, BrainstormJournal } from './brainstorm-host-types'
import { StructuredAgentSessionBrainstorms } from './brainstorm-host-model'

/** The sender the host's operation ledger scopes a brainstorm's event turns under. */
export const BRAINSTORM_CALLER_KEY = 'quirky:brainstorm'

export type BrainstormHostSurface = {
  deps: () => Pick<StructuredAgentSessionHostDeps, 'store' | 'resolveWorkspacePath' | 'logger'>
  turnHost: StructuredAgentTurnHost
  journal: (sessionId: string) => Promise<BrainstormJournal>
  heldJournal: (sessionId: string) => Pick<BrainstormJournal, 'visitItems'> | undefined
  setPermissionMode: (sessionId: string, mode: string) => Promise<void>
  restartAgent: (sessionId: string) => Promise<void>
  agentLaunch: BrainstormAgentLaunch
}

export function createHostBrainstorms(
  host: BrainstormHostSurface
): StructuredAgentSessionBrainstorms {
  return new StructuredAgentSessionBrainstorms({
    turnHost: host.turnHost,
    callerKey: BRAINSTORM_CALLER_KEY,
    fence: (sessionId) => structuredAgentSessionConversationFence(host.deps().store, sessionId),
    agentLaunch: host.agentLaunch,
    journal: host.journal,
    heldJournal: host.heldJournal,
    workspace: async (sessionId) => {
      const { store, resolveWorkspacePath } = host.deps()
      const record = store.getRecord(sessionId)
      if (!record || !resolveWorkspacePath) {
        return null
      }
      return {
        path: await resolveAgentSessionLaunchDirectory({ store, resolveWorkspacePath }, record),
        kind: record.location.workspaceKind === 'folder' ? 'folder' : 'git',
        agent: record.provider,
        workspaceId: record.location.workspaceId
      }
    },
    scratchDir: (sessionId) => nativeChatScratchFolderFor(getProfileUserDataPath(), sessionId),
    permissionModes: {
      read: (sessionId) => host.deps().store.getRecord(sessionId)?.permissionMode,
      set: host.setPermissionMode
    },
    hasQuirkSkills: detectQuirkSkills,
    restartAgent: host.restartAgent,
    get logger() {
      return host.deps().logger
    }
  })
}

/** Tells the chat's brainstorm each turn that settles, so its stage advances on the agent's reply. */
export function subscribeBrainstormTurnSettlements(
  feed: {
    subscribeTurnCompletions: (
      subscriber: StructuredAgentSessionTurnCompletionSubscriber
    ) => () => void
  },
  brainstorms: Pick<StructuredAgentSessionBrainstorms, 'onTurnSettled'>,
  logger: Pick<StructuredAgentSessionHostDeps['logger'], 'warn'>
): void {
  feed.subscribeTurnCompletions({
    id: BRAINSTORM_CALLER_KEY,
    emit: (event) => {
      if (event.type === 'completion') {
        const { sessionId, turnId, outcome } = event.completion
        brainstorms.onTurnSettled(sessionId, turnId, outcome).catch((error: unknown) =>
          logger.warn('a brainstorm could not read a settled turn', {
            scope: 'brainstorm',
            sessionId,
            error
          })
        )
      }
    }
  })
}
