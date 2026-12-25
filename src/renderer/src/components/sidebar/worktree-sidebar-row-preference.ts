import {
  folderWorkspaceToWorktree,
  getFolderWorkspaceHostIdentity
} from '../../../../shared/folder-workspace-worktree'
import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { HostSectionRow } from '../../../../shared/sidebar-list/host-section-rows'
import { PINNED_GROUP_KEY, isViewSectionKey } from '../../../../shared/sidebar-list/group-keys'
import type {
  FolderWorkspaceRow,
  PinnedWorktreeDisplayPolicy,
  WorktreeRow
} from '../../../../shared/sidebar-list/row-types'

/** Whether a row repeats a workspace that has its own place: a saved view's copy, or a pinned one. */
export function isDuplicateSidebarRow(
  row: Pick<WorktreeRow | FolderWorkspaceRow, 'sectionKey'>,
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): boolean {
  return (
    isViewSectionKey(row.sectionKey) ||
    (pinnedDisplayPolicy === 'duplicate-in-groups' && row.sectionKey === PINNED_GROUP_KEY)
  )
}

// Why: duplicated rows represent one workspace to navigation and selection.
// Prefer its natural-group copy, falling back to a duplicate when that copy is hidden.
function getPreferredRows<SidebarRow extends WorktreeRow | FolderWorkspaceRow>(
  rows: readonly SidebarRow[],
  identityOf: (row: SidebarRow) => string,
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): SidebarRow[] {
  const preferredRows: SidebarRow[] = []
  const seen = new Set<string>()
  const addUnseen = (candidates: readonly SidebarRow[]): void => {
    for (const row of candidates) {
      const identity = identityOf(row)
      if (!seen.has(identity)) {
        preferredRows.push(row)
        seen.add(identity)
      }
    }
  }
  addUnseen(rows.filter((row) => !isDuplicateSidebarRow(row, pinnedDisplayPolicy)))
  addUnseen(rows)
  return preferredRows
}

export function getPreferredWorktreeRows(
  rows: readonly WorktreeRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): WorktreeRow[] {
  return getPreferredRows(rows, (row) => getWorktreeHostIdentity(row.worktree), pinnedDisplayPolicy)
}

export type RenderedWorkspaceRow = Pick<WorktreeRow, 'worktree' | 'repo'>

export function getRenderedWorkspaceRowsInSidebarOrder(
  rows: readonly HostSectionRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): RenderedWorkspaceRow[] {
  const itemRows = rows.filter((row): row is WorktreeRow => row.type === 'item')
  const preferredRowKeys = new Set(
    getPreferredWorktreeRows(itemRows, pinnedDisplayPolicy).map((row) => row.rowKey)
  )
  const folderRows = rows.filter(
    (row): row is FolderWorkspaceRow => row.type === 'folder-workspace'
  )
  const preferredFolderRowKeys = new Set(
    getPreferredRows(
      folderRows,
      (row) => getFolderWorkspaceHostIdentity(row.folderWorkspace),
      pinnedDisplayPolicy
    ).map((row) => row.key)
  )
  const renderedRows: RenderedWorkspaceRow[] = []

  for (const row of rows) {
    if (row.type === 'item' && preferredRowKeys.has(row.rowKey)) {
      renderedRows.push({ worktree: row.worktree, repo: row.repo })
    } else if (row.type === 'folder-workspace' && preferredFolderRowKeys.has(row.key)) {
      renderedRows.push({
        worktree: folderWorkspaceToWorktree(row.folderWorkspace),
        repo: undefined
      })
    }
  }
  return renderedRows
}

export function getRenderedWorktreesInSidebarOrder(
  rows: readonly HostSectionRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): Worktree[] {
  return getRenderedWorkspaceRowsInSidebarOrder(rows, pinnedDisplayPolicy).map(
    (row) => row.worktree
  )
}
