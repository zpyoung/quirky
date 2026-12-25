import { getRepoMapFromState } from '@/store/selectors'
import { getIndexedAllWorktrees } from '@/store/worktree-repo-index'
import type { AppState } from '@/store/types'
import type { SidebarViewSection } from '../../../../shared/sidebar-list/view-section-rows'
import { getPairedDeviceIdsByEnvironment } from '../../../../shared/workspace-creator-visibility'
import { resolveWorkspaceViewSections } from '../../../../shared/workspace-view/workspace-view-sections'
import { computeViewSections } from './view-section-membership'
import { buildVisibleWorktreeOptionsFromState } from './visible-worktree-options-from-state'
import { selectWorkspaceActivityFilterInputs } from './fork-workspace-activity-window/workspace-activity-filter-context'
import { resolveWindowWorkspaceViewFromState } from './workspace-views/workspace-view-window-resolution'
import { selectInheritedTagIndex } from './worktree-tags/inherited-tag-index'

const NO_KNOWN_TAGS: ReadonlySet<string> = new Set()

/** The sections All shows, from one store snapshot, for the row order replayed without React. */
export function selectViewSectionsFromState(state: AppState): SidebarViewSection[] {
  const sections = state.workspaceViewSections ?? []
  if (sections.length === 0 || resolveWindowWorkspaceViewFromState(state).kind !== 'all') {
    return []
  }
  const repoMap = getRepoMapFromState(state)
  return computeViewSections(
    // Why no tag catalog: it only decides a section's note, never what the section matches.
    resolveWorkspaceViewSections({
      sections,
      savedViews: state.savedWorkspaceViews ?? [],
      knownTagKeys: NO_KNOWN_TAGS,
      tagCatalogLoaded: false
    }),
    {
      ...buildVisibleWorktreeOptionsFromState(state, repoMap),
      pairedDeviceIdsByEnvironment: getPairedDeviceIdsByEnvironment(
        state.runtimeEnvironments,
        state.runtimeStatusByEnvironmentId
      ),
      workspaceTags: selectInheritedTagIndex(state),
      worktrees: getIndexedAllWorktrees(state.worktreesByRepo),
      folderWorkspaces: state.folderWorkspaces,
      projectGroups: state.projectGroups ?? [],
      workspaceActivity: { ...selectWorkspaceActivityFilterInputs(state), now: Date.now() },
      workspaceReview: {
        hideCompletedReviewWorkspaces: false,
        hidePassingCheckWorkspaces: false,
        prCache: state.prCache,
        hostedReviewCache: state.hostedReviewCache
      }
    }
  )
}
