import type { FolderWorkspace } from '../../../../../shared/folder-workspace-types'
import type { WorkspaceTagReader } from '../../../../../shared/worktree-tags/inherited-tags'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { WorkspaceFilterLineCounts } from './WorkspaceFilterLine'

/** What the filter line reports, counted from every row the window knows against what it shows. */
export function countFilterLineRows(args: {
  worktrees: readonly Worktree[]
  folderWorkspaces: readonly FolderWorkspace[]
  workspaceTags: WorkspaceTagReader
  visibleCount: number
  hasFilters: boolean
  tagFilterActive: boolean
  showArchived: boolean
  activityHiddenCount: number
}): WorkspaceFilterLineCounts {
  const rows = [...args.worktrees, ...args.folderWorkspaces]
  const live = rows.filter((row) => !row.isArchived)
  const liveTags = [
    ...args.worktrees.filter((row) => !row.isArchived).map(args.workspaceTags.tagsOfWorktree),
    ...args.folderWorkspaces
      .filter((row) => !row.isArchived)
      .map(args.workspaceTags.tagsOfFolderWorkspace)
  ]
  const archivedCount = rows.length - live.length
  return {
    hiddenByFilters: args.hasFilters
      ? Math.max(0, live.length - args.visibleCount - args.activityHiddenCount)
      : 0,
    hiddenArchived: args.showArchived ? 0 : archivedCount,
    hiddenByActivityWindow: args.activityHiddenCount,
    hostsWithoutTags: args.tagFilterActive
      ? liveTags.filter((tags) => tags === undefined).length
      : 0
  }
}
