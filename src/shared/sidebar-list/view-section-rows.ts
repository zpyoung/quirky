import type { ExecutionHostId } from '../execution-host'
import { getFolderWorkspaceHostIdentity } from '../folder-workspace-worktree'
import type { Repo } from '../repo-types'
import type { ViewSectionProblem } from '../workspace-view/workspace-view-sections'
import type { WorktreeOccurrencePlan, WorktreeOccurrenceSection } from '../worktree-occurrence-plan'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import type { Worktree } from '../worktree/types'
import {
  compareFolderWorkspacesForDisplay,
  type RenderableFolderWorkspace
} from './folder-workspace-lanes'
import { getViewSectionKey } from './group-keys'
import { getLaneHostWorktreeCounts, getLaneHostWorktreeIds } from './host-labels'
import { appendWorktreeRows, buildFolderWorkspaceRow } from './row-builders'
import type { Row } from './row-types'
import type { WorktreeGroupEntry } from './worktree-group-entry'

/** One saved view's section, with the workspaces its filters match right now. */
export type SidebarViewSection = {
  viewId: string
  label: string
  problem: ViewSectionProblem | null
  /** Host-qualified, for worktrees and folder workspaces alike, so a same-id twin never slips in. */
  memberIdentities: ReadonlySet<string>
}

type ViewSectionPlacement = {
  viewSection: SidebarViewSection
  folderWorkspaces: readonly RenderableFolderWorkspace[]
}

/**
 * The saved-view sections over the rows the list already shows. Every match is an extra copy: the
 * row keeps its pinned or natural place, and a row two sections match is listed in both.
 */
export function planViewSections(
  viewSections: readonly SidebarViewSection[],
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly RenderableFolderWorkspace[]
): {
  placements: ViewSectionPlacement[]
  occurrenceSections: (WorktreeOccurrenceSection<Worktree> & { group: WorktreeGroupEntry })[]
} {
  // Why: an empty list keeps its own empty state instead of a column of empty sections.
  if (worktrees.length === 0 && folderWorkspaces.length === 0) {
    return { placements: [], occurrenceSections: [] }
  }
  return {
    placements: viewSections.map((viewSection) => ({
      viewSection,
      folderWorkspaces: folderWorkspaces
        .filter(({ folderWorkspace }) =>
          viewSection.memberIdentities.has(getFolderWorkspaceHostIdentity(folderWorkspace))
        )
        .sort((left, right) =>
          compareFolderWorkspacesForDisplay(left.folderWorkspace, right.folderWorkspace)
        )
    })),
    occurrenceSections: viewSections.map(({ viewId, label, memberIdentities }) => {
      const items = worktrees.filter((worktree) =>
        memberIdentities.has(getWorktreeHostIdentity(worktree))
      )
      return {
        key: getViewSectionKey(viewId),
        group: { label, items, repoIds: new Set() },
        placement: 'rule',
        items
      }
    })
  }
}

/** Renders each saved-view section; one that matches nothing still shows its header. */
export function appendViewSectionRows(
  result: Row[],
  placements: readonly ViewSectionPlacement[],
  args: {
    repoMap: Map<string, Repo>
    defaultHostId: ExecutionHostId
    collapsedGroups: Set<string>
    occurrencePlan: WorktreeOccurrencePlan<Worktree>
    hostContextLabelByWorktreeIdentity?: ReadonlyMap<string, string>
  }
): void {
  const { repoMap, defaultHostId, collapsedGroups, occurrencePlan } = args
  for (const { viewSection, folderWorkspaces } of placements) {
    const key = getViewSectionKey(viewSection.viewId)
    const worktrees = (occurrencePlan.bySection.get(key) ?? []).map(({ row }) => row)
    result.push({
      type: 'header',
      key,
      label: viewSection.label,
      count: worktrees.length + folderWorkspaces.length,
      icon: { kind: 'saved-view' },
      viewSection: { viewId: viewSection.viewId, problem: viewSection.problem },
      hostWorktreeCounts: getLaneHostWorktreeCounts(
        worktrees,
        folderWorkspaces,
        repoMap,
        defaultHostId
      ),
      hostWorktreeIds: getLaneHostWorktreeIds(worktrees, folderWorkspaces, repoMap, defaultHostId),
      worktreeIds: worktrees.map((worktree) => worktree.id)
    })
    if (collapsedGroups.has(key)) {
      continue
    }
    appendWorktreeRows(result, repoMap, occurrencePlan, {
      collapsedGroups,
      groupDepth: 0,
      sectionKey: key,
      hostContextLabelByWorktreeIdentity: args.hostContextLabelByWorktreeIdentity
    })
    for (const pair of folderWorkspaces) {
      result.push(buildFolderWorkspaceRow(pair, 0, key))
    }
  }
}
