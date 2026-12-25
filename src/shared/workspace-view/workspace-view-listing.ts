import type { RuntimeWorktreeListResult } from '../runtime-worktree-contracts'
import type { EffectiveWorkspaceView, WorkspaceViewState } from './effective-workspace-view'

/** A view as its host saved it; a window's unsaved edits are never part of it. */
export type WorkspaceViewSummary = WorkspaceViewState & {
  id: string
  name: string
  kind: EffectiveWorkspaceView['kind']
  /** On the tab strip. */
  starred: boolean
  /** Tags the view was saved with that no longer exist; `filters.tags` leaves them out. */
  deletedTags: string[]
  /** Tags this host does not have but a paired server may; `filters.tags` keeps them. */
  unresolvedTags: string[]
}

export type WorkspaceViewListResult = { views: WorkspaceViewSummary[] }
export type WorkspaceViewShowResult = { view: WorkspaceViewSummary }

/** The workspaces a view matches on one host, folder workspaces included, in the view's order. */
export type WorkspaceViewWorktreesResult = RuntimeWorktreeListResult & {
  view: WorkspaceViewSummary
}
