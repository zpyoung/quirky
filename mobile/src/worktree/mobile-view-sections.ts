import type { ExecutionHostId } from '../../../src/shared/execution-host'
import type { SidebarViewSection } from '../../../src/shared/sidebar-list/view-section-rows'
import { resolveWorkspaceViewSections } from '../../../src/shared/workspace-view/workspace-view-sections'
import { ALL_WORKSPACE_VIEW_ID } from '../../../src/shared/workspace-view/workspace-view-ui'
import { composeWorktreeHostIdentity } from '../../../src/shared/worktree/host-qualified-identity'
import type { Worktree } from './workspace-list-types'
import { getResolvedWorktreeRowIdentity } from './worktree-host-context-labels'
import { filterWorktrees } from './workspace-list-sections'
import type { MobileViewState } from './workspace-view-settings'

const NO_VIEW_SECTIONS: readonly SidebarViewSection[] = []
const NO_KNOWN_TAGS: ReadonlySet<string> = new Set()

/**
 * The desktop's saved-view sections over the rows this phone was served, on All only. The phone
 * reads which views are sections and never changes them.
 */
export function resolveMobileViewSections(
  view: Pick<MobileViewState, 'activeViewId' | 'savedViews' | 'viewSections'>,
  worktrees: Worktree[],
  repoHostIdByRepoId: ReadonlyMap<string, ExecutionHostId>
): readonly SidebarViewSection[] {
  if (view.activeViewId !== ALL_WORKSPACE_VIEW_ID || view.viewSections.length === 0) {
    return NO_VIEW_SECTIONS
  }
  // The phone has no tag catalog, so a section over a deleted tag only reads as having no matches.
  return resolveWorkspaceViewSections({
    sections: view.viewSections,
    savedViews: view.savedViews,
    knownTagKeys: NO_KNOWN_TAGS,
    tagCatalogLoaded: false
  }).map(({ viewId, label, filters, problem }) => ({
    viewId,
    label,
    problem,
    memberIdentities: new Set(
      filters
        ? filterWorktrees(worktrees, filters, '', repoHostIdByRepoId).flatMap((row) => [
            getResolvedWorktreeRowIdentity(row, repoHostIdByRepoId),
            // The sidebar feed keeps `|id` for a row whose metadata names no host.
            composeWorktreeHostIdentity(row.hostId, row.worktreeId)
          ])
        : []
    )
  }))
}
