// The change owners of one host's chats. A chat has some only while its person has the module on.

import { DELEGATION_CONTRACT } from '../../../shared/harness-bridge/delegation-contract'
import type { VerificationItem } from '../../../shared/verification-checklist'
import { worktreeWorkspaceKey } from '../../../shared/workspace-scope'
import type { HarnessBridgeRecords } from '../../pi/harness-bridge/harness-bridge-records'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/structured-agent-session-host-types'
import type { ChatDelegation } from '../delegation/chat-delegation'
import { hostTurnWorkspace } from '../turn-review/snapshots/host-turn-workspace'
import { ChatOwnership } from './chat-ownership'

type Checks = {
  files: (sessionId: string) => Promise<string | null>
  isWorking: (sessionId: string) => boolean
  isUntouched: (sessionId: string) => boolean
  recheck: (sessionId: string) => void
}

export type HostChangeOwnership = {
  /** Null for a chat this host doesn't have. */
  of(sessionId: string): ChatOwnership | null
  /** What a decision is still missing for, or no longer is. Empty while the module is off. */
  held(sessionId: string): Promise<VerificationItem[]>
  forget(sessionId: string): void
}

export function createHostChangeOwnership(
  deps: () => Pick<
    StructuredAgentSessionHostDeps,
    'store' | 'adapter' | 'resolveWorkspacePath' | 'logger'
  >,
  records: HarnessBridgeRecords,
  checks: Checks,
  delegationOf: (sessionId: string) => ChatDelegation | null
): HostChangeOwnership {
  const chats = new Map<string, ChatOwnership>()
  const source = (sessionId: string) => {
    const { store, adapter } = deps()
    return adapter.changeOwners?.(sessionId, store.getRecord(sessionId)?.provider) ?? null
  }
  const of = (sessionId: string): ChatOwnership | null => {
    const known = chats.get(sessionId)
    const location = deps().store.getRecord(sessionId)?.location
    if (known || !location) {
      return known ?? null
    }
    const { executionHostId, workspaceId, workspaceKind } = location
    const chat = new ChatOwnership({
      source: () => source(sessionId),
      chat: { host: executionHostId, workspace: workspaceId, workspaceKind, session: sessionId },
      workspaceId: workspaceKind === 'folder' ? workspaceId : worktreeWorkspaceKey(workspaceId),
      folder: async () => (await hostTurnWorkspace(deps(), sessionId))?.directory ?? null,
      workspaceFolder: async () => (await deps().resolveWorkspacePath?.(workspaceId)) ?? null,
      files: () => checks.files(sessionId),
      isWorking: () => checks.isWorking(sessionId),
      isUntouched: () => checks.isUntouched(sessionId),
      recheck: () => checks.recheck(sessionId),
      delegation: () => {
        const { store, adapter } = deps()
        const provider = store.getRecord(sessionId)?.provider
        const { state } = adapter.contextStanding?.(
          sessionId,
          provider,
          DELEGATION_CONTRACT.id
        ) ?? {
          state: 'unsupported'
        }
        return state === 'off' || state === 'unsupported' ? null : delegationOf(sessionId)
      },
      records,
      get logger() {
        return deps().logger
      }
    })
    chats.set(sessionId, chat)
    return chat
  }
  return {
    of,
    held: async (sessionId) => (source(sessionId) && (await of(sessionId)?.held())) || [],
    forget(sessionId) {
      chats.get(sessionId)?.stop()
      chats.delete(sessionId)
    }
  }
}
