import type { ExecutionHostId } from '../../../../shared/execution-host'
import { isFloatingWorkspaceId } from '../../../../shared/floating-workspace-worktree'
import { resolveWorkspaceDirectory, type WorkspaceDirectoryState } from '@/lib/workspace-directory'
import type { StructuredSessionLaunchDirectory } from '@/store/slices/structured-session-launch-directories'
import { isStructuredTab } from '../../../../shared/structured-agent-session-tab'
import { relativePathInsideRoot } from '../../../../shared/cross-platform-path'

type NativeChatDirectoryTab = {
  id: string
  entityId?: string
  contentType?: string
  agentSessionAgent?: unknown
  executionHostId?: ExecutionHostId
}

export type NativeChatTabDirectoryState = WorkspaceDirectoryState & {
  unifiedTabsByWorktree?: Record<string, readonly NativeChatDirectoryTab[]>
  structuredSessionLaunchDirectoryByTabId?: Record<string, StructuredSessionLaunchDirectory>
}

export type NativeChatTabDirectoryResolution =
  | { status: 'resolved'; directory: string }
  /** A floating structured chat whose pinned folder the status feed has not delivered yet. */
  | { status: 'awaiting-pin' }
  | { status: 'unavailable' }

/** A host-projected pin can name a subfolder; a floating chat must wait for its pin. */
export function resolveNativeChatTabDirectoryResolution(
  state: NativeChatTabDirectoryState,
  tabId: string,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): NativeChatTabDirectoryResolution {
  const tab = state.unifiedTabsByWorktree?.[worktreeId]?.find(
    (candidate) => candidate.id === tabId && isStructuredTab(candidate)
  )
  return resolveOwnedNativeChatTabDirectory(state, tab, worktreeId, executionHostId)
}

export function resolveOwnedNativeChatTabDirectory(
  state: NativeChatTabDirectoryState,
  candidate: NativeChatDirectoryTab | undefined,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): NativeChatTabDirectoryResolution {
  const tab = candidate && isStructuredTab(candidate) ? candidate : undefined
  const owner = executionHostId ?? tab?.executionHostId
  const recorded = tab && state.structuredSessionLaunchDirectoryByTabId?.[tab.id]
  const pinned = tab && recorded?.sessionId === tab.entityId ? recorded?.launchDirectory : undefined
  if (tab && isFloatingWorkspaceId(worktreeId)) {
    if (owner && owner !== 'local') {
      return { status: 'unavailable' }
    }
    return pinned ? { status: 'resolved', directory: pinned } : { status: 'awaiting-pin' }
  }
  const root = resolveWorkspaceDirectory(state, worktreeId, owner)
  if (!root) {
    return { status: 'unavailable' }
  }
  return {
    status: 'resolved',
    directory: pinned && relativePathInsideRoot(root, pinned) ? pinned : root
  }
}

export function resolveNativeChatTabDirectory(
  state: NativeChatTabDirectoryState,
  tabId: string,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): string | null {
  const resolution = resolveNativeChatTabDirectoryResolution(
    state,
    tabId,
    worktreeId,
    executionHostId
  )
  return resolution.status === 'resolved' ? resolution.directory : null
}
