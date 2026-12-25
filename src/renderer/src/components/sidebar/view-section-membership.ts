import type { FolderWorkspace } from '../../../../shared/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../shared/project-group-types'
import type { Repo } from '../../../../shared/repo-types'
import type { SidebarViewSection } from '../../../../shared/sidebar-list/view-section-rows'
import { filterWorkspaceRows } from '../../../../shared/workspace-view/workspace-row-filters'
import type { ResolvedViewSection } from '../../../../shared/workspace-view/workspace-view-sections'
import type { WorkspaceTagReader } from '../../../../shared/worktree-tags/inherited-tags'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  buildDesktopWorkspaceRowFactReader,
  type DesktopWorkspaceRowFactInputs
} from './desktop-workspace-row-facts'
import { withForkWorkspaceRowFacts } from './fork-workspace-activity-window/fork-workspace-row-facts'
import type { WorkspaceActivityFilterContext } from './fork-workspace-activity-window/workspace-activity-filter'
import type { WorkspaceReviewFilterContext } from './fork-workspace-review-filters/workspace-review-filter'
import { selectVisibleFolderWorkspaces } from './worktree-list/listing/visible-folder-workspaces'

/** The live facts every section's filters read; each section brings its own window and flags. */
export type ViewSectionFacts = Omit<
  DesktopWorkspaceRowFactInputs,
  'repoMap' | 'workspaceTags' | 'showArchivedWorkspaces' | 'onlyWorktreeKeys'
> & {
  repoMap: Map<string, Repo>
  workspaceTags: WorkspaceTagReader
  worktrees: readonly Worktree[]
  folderWorkspaces: readonly FolderWorkspace[]
  projectGroups: readonly ProjectGroup[]
  /** Undefined while no section uses a time-based window. */
  workspaceActivity: WorkspaceActivityFilterContext | undefined
  workspaceReview: WorkspaceReviewFilterContext
}

const NO_MEMBERS: ReadonlySet<string> = new Set()

function selectMemberIdentities(
  { filters, activityFilters }: ResolvedViewSection,
  facts: ViewSectionFacts
): ReadonlySet<string> {
  if (!filters || !activityFilters) {
    return NO_MEMBERS
  }
  // Why no selection: the open workspace is exempt from a view's window, and clicking a row must
  // not add it to a section.
  const workspaceActivity = facts.workspaceActivity && {
    ...facts.workspaceActivity,
    workspaceActivityWindow: activityFilters.activityWindow,
    workspaceActivityCustomDays: activityFilters.activityCustomDays,
    selectedWorkspaceId: null,
    selectedHostId: null
  }
  const worktrees = filterWorkspaceRows(
    facts.worktrees,
    filters,
    withForkWorkspaceRowFacts(
      buildDesktopWorkspaceRowFactReader({
        ...facts,
        showArchivedWorkspaces: !activityFilters.hideArchivedWorkspaces
      }),
      {
        repoMap: facts.repoMap,
        workspaceActivity,
        workspaceReview: {
          ...facts.workspaceReview,
          hideCompletedReviewWorkspaces: activityFilters.hideCompletedReviewWorkspaces,
          hidePassingCheckWorkspaces: activityFilters.hidePassingCheckWorkspaces
        }
      }
    )
  )
  const { visibleFolderWorkspaces } = selectVisibleFolderWorkspaces({
    folderWorkspaces: facts.folderWorkspaces,
    projectGroups: facts.projectGroups,
    defaultHostId: facts.defaultHostId,
    visibleHostIdSet: filters.visibleHostIds && new Set(filters.visibleHostIds),
    hideWorkspacesFromOtherDevices: filters.hideWorkspacesFromOtherDevices,
    pairedDeviceIdsByEnvironment: facts.pairedDeviceIdsByEnvironment,
    activityContext: workspaceActivity,
    workspaceTags: facts.workspaceTags,
    workspaceTagFilter: filters.tags
  })
  return new Set([
    ...worktrees.map(getWorktreeHostIdentity),
    ...visibleFolderWorkspaces.map(getFolderWorkspaceHostIdentity)
  ])
}

/** Runs each section's saved filters over the live workspaces; nothing is read from or written to a group. */
export function computeViewSections(
  sections: readonly ResolvedViewSection[],
  facts: ViewSectionFacts
): SidebarViewSection[] {
  return sections.map((section) => ({
    viewId: section.viewId,
    label: section.label,
    problem: section.problem,
    memberIdentities: selectMemberIdentities(section, facts)
  }))
}
