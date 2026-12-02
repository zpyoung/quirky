import type { Repo } from '../../shared/repo-types'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import { resolveWorktreeMetaOwner } from '../persistence/host-qualified-worktree-meta'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { FolderWorkspace } from '../../shared/folder-workspace-types'
import type { HostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import type { WorktreePortBlock } from '../../shared/worktree/port-block-types'
import { folderWorkspacePortBlockKey, worktreePortBlockKey } from './worktree-port-blocks'

/** The slice of the store port-block assignment reads and writes; optional members are absent in partial stores. */
export type PortBlockAssignmentStore = {
  getRepos: () => readonly Repo[]
  getWorktreeMeta: (worktreeId: string) => WorktreeMeta | undefined
  getWorktreeMetaForHost?: (
    worktreeId: string,
    hostId: HostWorktreeTarget['hostId']
  ) => WorktreeMeta | undefined
  setWorktreeMeta: (target: HostWorktreeTarget, updates: Partial<WorktreeMeta>) => unknown
  getFolderWorkspace?: (id: string) => FolderWorkspace | undefined
  updateFolderWorkspace?: (
    id: string,
    updates: Pick<Partial<FolderWorkspace>, 'portBlock'>
  ) => unknown
  allocateWorktreePortBlock?: (key: string) => WorktreePortBlock | null
  getWorktreePortBlock?: (key: string) => WorktreePortBlock | null
  isWorktreePortRangeExhausted?: () => boolean
}

/** A mirror write the renderer's rows have not seen: a worktree row of `repoId`, or a folder workspace row. */
export type PortBlockMirrorChange = { kind: 'worktree'; repoId: string } | { kind: 'folder' }

export type PortBlockMirrorListener = (change: PortBlockMirrorChange) => void

/** True when a null block means every block in the host's range is taken. */
export function isPortRangeExhausted(store: PortBlockAssignmentStore): boolean {
  return store.isWorktreePortRangeExhausted?.() === true
}

/**
 * The worktree's block, allocated on first use and mirrored into its metadata so listings carry it.
 * Null when the host has no allocator, the row has no durable identity yet, or the range is full.
 */
export function ensureWorktreePortBlock(
  store: PortBlockAssignmentStore,
  target: HostWorktreeTarget,
  onMirrored?: PortBlockMirrorListener
): WorktreePortBlock | null {
  if (!store.allocateWorktreePortBlock) {
    return null
  }
  const meta =
    store.getWorktreeMetaForHost?.(target.id, target.hostId) ?? store.getWorktreeMeta(target.id)
  const key = worktreePortBlockKey(target.id, meta)
  if (!meta || !key) {
    return null
  }
  const block = store.allocateWorktreePortBlock(key)
  if (block && meta.portBlock?.start !== block.start) {
    store.setWorktreeMeta(target, { portBlock: block })
    onMirrored?.({ kind: 'worktree', repoId: getRepoIdFromWorktreeId(target.id) })
  }
  return block
}

export function ensureFolderWorkspacePortBlock(
  store: PortBlockAssignmentStore,
  folderWorkspaceId: string,
  onMirrored?: PortBlockMirrorListener
): WorktreePortBlock | null {
  const workspace = store.getFolderWorkspace?.(folderWorkspaceId)
  if (!workspace || !store.allocateWorktreePortBlock) {
    return null
  }
  const block = store.allocateWorktreePortBlock(folderWorkspacePortBlockKey(folderWorkspaceId))
  if (block && workspace.portBlock?.start !== block.start) {
    store.updateFolderWorkspace?.(folderWorkspaceId, { portBlock: block })
    onMirrored?.({ kind: 'folder' })
  }
  return block
}

/**
 * The block for a workspace named by its id: a git or folder-project worktree id, or a folder
 * workspace key. Null when the id is ambiguous across same-id twins or has no record here.
 */
export function ensurePortBlockForWorkspaceId(
  store: PortBlockAssignmentStore,
  workspaceId: string,
  onMirrored?: PortBlockMirrorListener
): WorktreePortBlock | null {
  if (!store.allocateWorktreePortBlock) {
    return null
  }
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return ensureFolderWorkspacePortBlock(store, scope.folderWorkspaceId, onMirrored)
  }
  const target = resolveWorktreeMetaOwner(store, workspaceId)
  return target ? ensureWorktreePortBlock(store, target, onMirrored) : null
}
