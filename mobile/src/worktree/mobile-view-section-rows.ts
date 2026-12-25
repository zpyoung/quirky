import type { ExecutionHostId } from '../../../src/shared/execution-host'
import { getViewSectionKey } from '../../../src/shared/sidebar-list/group-keys'
import type { SidebarViewSection } from '../../../src/shared/sidebar-list/view-section-rows'
import type { ViewSectionProblem } from '../../../src/shared/workspace-view/workspace-view-sections'
import type { WorktreeOccurrenceSection } from '../../../src/shared/worktree-occurrence-plan'
import { withFolderWorkspacesLast } from './folder-workspace-lane-order'
import type { Section, Worktree } from './workspace-list-types'
import { getResolvedWorktreeRowIdentity } from './worktree-host-context-labels'

/** Why a section is empty, as the desktop's header says it. */
export function mobileViewSectionNote(
  problem: ViewSectionProblem | null,
  count: number
): string | undefined {
  if (problem?.kind === 'view-deleted') {
    return 'View deleted'
  }
  return count === 0 ? 'No matches' : undefined
}

/** The saved views' sections over the rows shown; a row also keeps its own place below. */
export function buildMobileViewSectionRows(
  viewSections: readonly SidebarViewSection[],
  rows: readonly Worktree[],
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>,
  searching: boolean
): (Section & WorktreeOccurrenceSection<Worktree>)[] {
  if (rows.length === 0) {
    return []
  }
  return viewSections.flatMap(({ viewId, label, problem, memberIdentities }) => {
    const data = [
      ...withFolderWorkspacesLast(
        rows.filter((row) =>
          memberIdentities.has(getResolvedWorktreeRowIdentity(row, repoHostIdByRepoId))
        )
      )
    ]
    if (searching && data.length === 0) {
      return []
    }
    const note = mobileViewSectionNote(problem, data.length)
    return {
      key: getViewSectionKey(viewId),
      title: label,
      icon: 'saved-view',
      ...(note ? { note } : {}),
      data,
      items: data,
      placement: 'rule'
    }
  })
}
