import { parseWorkspaceKey } from '../../../../../shared/workspace-scope'
import { applyWorktreeUpdates } from '../worktree-helpers'
import {
  applyDetectedWorktreeUpdates,
  findKnownWorktreeById
} from '../worktrees/listing/detected-worktree-meta'
import type { ExecutionHostId } from '../../../../../shared/execution-host'
import type { WorktreeMeta } from '../../../../../shared/worktree/meta-types'
import { raiseUnreadSource, type UnreadSource } from '../../../../../shared/worktree/unread-source'
import type { FolderWorkspace } from '../../../../../shared/folder-workspace-types'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspace-execution-host'
import type { AppState } from '../../types'
import { persistPassiveWorktreeMetaForOwner } from '../worktrees/listing/worktree-owner-settings'
import type { WorkspaceAttentionGet, WorkspaceAttentionSet } from './workspace-attention-contract'
import { workspaceHasLiveMarker } from './workspace-live-markers'
import { QUIRKY_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../shared/sidebar-inputs-switch'
import { WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY } from '../../../../../shared/workspace-unread-raise-capability'
import {
  readCachedRuntimeEnvironmentCapability,
  runtimeEnvironmentSupportsCapability
} from '@/runtime/runtime-rpc-client'
import { tryRuntimeTargetForWorktreeOwner } from '../worktrees/listing/worktree-owner-target'

// The persisted workspace flag `isUnread`. Only the workspace-attention module writes it.

export function markWorkspaceUnreadFlag(
  set: WorkspaceAttentionSet,
  get: WorkspaceAttentionGet,
  worktreeId: string,
  source: UnreadSource
): void {
  if (!QUIRKY_SIDEBAR_INPUTS_IS_MAIN) {
    raiseWorkspaceUnreadFlag(set, get, worktreeId, source)
    return
  }
  // Switch point: the owning host raises the flag from the same news, unless it is older.
  void ownerRaisesUnreadFlag(get(), worktreeId).then((ownerRaises) => {
    if (!ownerRaises) {
      raiseWorkspaceUnreadFlag(set, get, worktreeId, source)
    }
  })
}

type UnreadRaise = { flipsFlag: boolean; unreadSource: UnreadSource }

/**
 * What a raise changes on a row. An unread row with no recorded source keeps it unknown, so a
 * later bell cannot reclassify a flag an older client set.
 */
function planUnreadRaise(
  row: { isUnread: boolean; unreadSource?: UnreadSource | null },
  source: UnreadSource
): UnreadRaise | null {
  if (!row.isUnread) {
    return { flipsFlag: true, unreadSource: source }
  }
  if (!row.unreadSource) {
    return null
  }
  const unreadSource = raiseUnreadSource(row.unreadSource, source)
  return unreadSource === row.unreadSource ? null : { flipsFlag: false, unreadSource }
}

/**
 * Whether the owning host raises the flag itself. A local owner runs this build (main, its SSH
 * hosts, or the host that served the browser client). A paired server answers by capability; an
 * unreadable status raises here, so no flag is lost.
 */
async function ownerRaisesUnreadFlag(state: AppState, worktreeId: string): Promise<boolean> {
  const workspaceScope = parseWorkspaceKey(worktreeId)
  const folderRow =
    workspaceScope?.type === 'folder'
      ? folderRowToMark(state, worktreeId, workspaceScope.folderWorkspaceId)
      : undefined
  const target = tryRuntimeTargetForWorktreeOwner(
    state,
    worktreeId,
    folderRow ? getFolderWorkspaceHostId(folderRow, state.projectGroups) : undefined
  )
  if (!target) {
    return false
  }
  if (target.kind === 'local') {
    return true
  }
  // Why the cached answer first: a per-raise probe would delay the flag past a screen arrival.
  const cached = readCachedRuntimeEnvironmentCapability(
    target.environmentId,
    WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY
  )
  if (cached !== null) {
    return cached
  }
  return runtimeEnvironmentSupportsCapability(
    target.environmentId,
    WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY
  ).catch(() => false)
}

/** Same-id folder rows: the on-screen host's, else the first. */
function folderRowToMark(
  state: AppState,
  worktreeId: string,
  folderWorkspaceId: string
): FolderWorkspace | undefined {
  const host = onScreenHostId(state, worktreeId)
  return state.folderWorkspaces.find(
    (workspace) =>
      workspace.id === folderWorkspaceId &&
      (!host || getFolderWorkspaceHostId(workspace, state.projectGroups) === host)
  )
}

function raiseWorkspaceUnreadFlag(
  set: WorkspaceAttentionSet,
  get: WorkspaceAttentionGet,
  worktreeId: string,
  source: UnreadSource
): void {
  const stamp = { lastActivityAt: Date.now() }
  const workspaceScope = parseWorkspaceKey(worktreeId)
  if (workspaceScope?.type === 'folder') {
    const folderWorkspaceId = workspaceScope.folderWorkspaceId
    const state = get()
    const marked = folderRowToMark(state, worktreeId, folderWorkspaceId)
    const raise = marked ? planUnreadRaise(marked, source) : null
    if (!marked || !raise) {
      return
    }
    const updates: Partial<FolderWorkspace> = raise.flipsFlag
      ? { isUnread: true, unreadSource: raise.unreadSource, ...stamp }
      : { unreadSource: raise.unreadSource }
    set((s) => ({
      folderWorkspaces: s.folderWorkspaces.map((workspace) =>
        workspace === marked ? { ...workspace, ...updates } : workspace
      ),
      ...(raise.flipsFlag ? { sortEpoch: s.sortEpoch + 1 } : {})
    }))
    // Why the row's own host: the row flipped here is the owner updateFolderWorkspace writes.
    void get().updateFolderWorkspace(folderWorkspaceId, updates, {
      executionHostId: getFolderWorkspaceHostId(marked, state.projectGroups)
    })
    return
  }
  const persisted: { updates: Partial<WorktreeMeta> | null } = { updates: null }
  set((s) => {
    const worktree = findKnownWorktreeById(s, worktreeId)
    const raise = worktree ? planUnreadRaise(worktree, source) : null
    if (!raise) {
      return s
    }
    const updates = raise.flipsFlag
      ? { isUnread: true, unreadSource: raise.unreadSource, ...stamp }
      : { unreadSource: raise.unreadSource }
    persisted.updates = updates
    const nextWorktrees = applyWorktreeUpdates(s.worktreesByRepo, worktreeId, updates)
    const nextDetectedWorktrees = applyDetectedWorktreeUpdates(
      s.detectedWorktreesByRepo,
      worktreeId,
      updates
    )
    return {
      ...(nextWorktrees !== s.worktreesByRepo
        ? {
            worktreesByRepo: nextWorktrees,
            ...(raise.flipsFlag ? { sortEpoch: s.sortEpoch + 1 } : {})
          }
        : {}),
      ...(nextDetectedWorktrees !== s.detectedWorktreesByRepo
        ? { detectedWorktreesByRepo: nextDetectedWorktrees }
        : {})
    }
  })

  if (!persisted.updates) {
    return
  }

  persistPassiveWorktreeMetaForOwner(
    get,
    worktreeId,
    persisted.updates,
    'persist unread worktree state'
  )
}

export function clearWorkspaceUnreadFlag(
  set: WorkspaceAttentionSet,
  get: WorkspaceAttentionGet,
  worktreeId: string,
  /** Folder rows share an id across hosts: the on-screen host's row, or null for every row. */
  executionHostId?: ExecutionHostId | null,
  requiredSource?: UnreadSource
): void {
  const workspaceScope = parseWorkspaceKey(worktreeId)
  if (workspaceScope?.type === 'folder') {
    const folderWorkspaceId = workspaceScope.folderWorkspaceId
    const { folderWorkspaces, projectGroups } = get()
    const hostOf = (workspace: FolderWorkspace): ExecutionHostId =>
      getFolderWorkspaceHostId(workspace, projectGroups)
    const cleared = folderWorkspaces.filter(
      (workspace) =>
        workspace.id === folderWorkspaceId &&
        workspace.isUnread &&
        (requiredSource === undefined || workspace.unreadSource === requiredSource) &&
        (!executionHostId || hostOf(workspace) === executionHostId)
    )
    if (cleared.length === 0) {
      return
    }
    // Why: flip locally first so repeated reads dedupe on the guard above before the IPC round-trip lands.
    set((s) => ({
      folderWorkspaces: s.folderWorkspaces.map((workspace) =>
        cleared.includes(workspace)
          ? { ...workspace, isUnread: false, unreadSource: null }
          : workspace
      )
    }))
    for (const workspace of cleared) {
      void get().updateFolderWorkspace(
        folderWorkspaceId,
        { isUnread: false },
        { executionHostId: hostOf(workspace) }
      )
    }
    return
  }
  let shouldPersist = false
  set((s) => {
    const worktree = findKnownWorktreeById(s, worktreeId)
    if (
      !worktree?.isUnread ||
      (requiredSource !== undefined && worktree.unreadSource !== requiredSource)
    ) {
      // Why: return `s` (not {}) to keep the object reference on a no-op, avoiding selector churn.
      return s
    }
    shouldPersist = true
    const nextWorktrees = applyWorktreeUpdates(s.worktreesByRepo, worktreeId, {
      isUnread: false,
      unreadSource: null
    })
    const nextDetectedWorktrees = applyDetectedWorktreeUpdates(
      s.detectedWorktreesByRepo,
      worktreeId,
      {
        isUnread: false,
        unreadSource: null
      }
    )
    return {
      ...(nextWorktrees !== s.worktreesByRepo ? { worktreesByRepo: nextWorktrees } : {}),
      ...(nextDetectedWorktrees !== s.detectedWorktreesByRepo
        ? { detectedWorktreesByRepo: nextDetectedWorktrees }
        : {})
    }
  })

  if (!shouldPersist) {
    return
  }

  persistPassiveWorktreeMetaForOwner(
    get,
    worktreeId,
    { isUnread: false },
    'persist cleared unread worktree state'
  )
}

/**
 * The flag follows its markers — a read or removal clears it once no live marker remains.
 * Why every same-id folder row without a host: tabs are keyed by workspace id, not host, so a
 * marker can't be attributed to one host's row; a row is lowered only when the shared id has no
 * live marker at all, so purging host A's tabs lowers host B only if B holds none either.
 */
export function settleWorkspaceUnreadFlag(
  set: WorkspaceAttentionSet,
  get: WorkspaceAttentionGet,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): void {
  // Why only downward: raising here would override another client's Mark as read with this
  // renderer's local markers; marking already raises the flag together with its marker.
  if (!workspaceHasLiveMarker(get(), worktreeId)) {
    clearWorkspaceUnreadFlag(set, get, worktreeId, executionHostId)
  }
}

export function settleAgentTurnUnreadFlag(
  set: WorkspaceAttentionSet,
  get: WorkspaceAttentionGet,
  worktreeId: string
): void {
  const settle = (): void => {
    const state = get()
    if (!workspaceHasLiveMarker(state, worktreeId)) {
      const scope = parseWorkspaceKey(worktreeId)
      if (
        scope?.type === 'folder' &&
        state.folderWorkspaces.filter((workspace) => workspace.id === scope.folderWorkspaceId)
          .length > 1
      ) {
        return
      }
      clearWorkspaceUnreadFlag(set, get, worktreeId, undefined, 'agent')
    }
  }
  if (!QUIRKY_SIDEBAR_INPUTS_IS_MAIN) {
    settle()
    return
  }
  // A client cannot account for markers the owner saw while this window was disconnected.
  void ownerRaisesUnreadFlag(get(), worktreeId).then((ownerRaises) => {
    if (!ownerRaises) {
      settle()
    }
  })
}

/** The host whose row is on screen: the active workspace's, else null (every same-id row). */
export function onScreenHostId(
  state: Pick<AppState, 'activeWorktreeId' | 'activeWorkspaceExecutionHostId'>,
  worktreeId: string
): ExecutionHostId | null {
  return worktreeId === state.activeWorktreeId ? state.activeWorkspaceExecutionHostId : null
}

/** The flag {@link clearWorkspaceUnreadFlag} would clear. */
export function isWorkspaceFlagSet(
  state: Parameters<typeof findKnownWorktreeById>[0] & Pick<AppState, 'projectGroups'>,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): boolean {
  const workspaceScope = parseWorkspaceKey(worktreeId)
  if (workspaceScope?.type === 'folder') {
    return state.folderWorkspaces.some(
      (workspace) =>
        workspace.id === workspaceScope.folderWorkspaceId &&
        Boolean(workspace.isUnread) &&
        (!executionHostId ||
          getFolderWorkspaceHostId(workspace, state.projectGroups) === executionHostId)
    )
  }
  return Boolean(findKnownWorktreeById(state, worktreeId)?.isUnread)
}
