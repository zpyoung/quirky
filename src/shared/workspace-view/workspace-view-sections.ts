import type { WorkspaceViewActivityFilters } from '../fork-workspace-view-filters/workspace-view-activity-filters'
import { splitDeletedTagFilters } from './deleted-tag-filters'
import { savedViewActivityFilters } from './effective-workspace-view'
import type { WorkspaceViewFilters } from './workspace-row-filters'
import type { SavedWorkspaceView, WorkspaceViewSection } from './workspace-view-ui'

/** Why a section matches less than it was set up to. */
export type ViewSectionProblem =
  | { kind: 'view-deleted' }
  | { kind: 'tags-deleted'; tags: readonly string[] }

/** What a section lists by; `filters` is null when its view was deleted, so nothing can match. */
export type ResolvedViewSection = {
  viewId: string
  label: string
  filters: WorkspaceViewFilters | null
  activityFilters: WorkspaceViewActivityFilters | null
  problem: ViewSectionProblem | null
}

/**
 * Each section with the filters it lists by. Deleted tags stay in the filters: opening the view
 * drops them and shows more, but a section that did the same would fill with unrelated workspaces.
 */
export function resolveWorkspaceViewSections(args: {
  sections: readonly WorkspaceViewSection[]
  savedViews: readonly SavedWorkspaceView[]
  knownTagKeys: ReadonlySet<string>
  tagCatalogLoaded: boolean
}): ResolvedViewSection[] {
  const viewById = new Map(args.savedViews.map((view) => [view.id, view]))
  return args.sections.map(({ viewId, name }) => {
    const view = viewById.get(viewId)
    if (!view) {
      return {
        viewId,
        label: name,
        filters: null,
        activityFilters: null,
        problem: { kind: 'view-deleted' }
      }
    }
    const { deletedTags } = splitDeletedTagFilters(
      view.filters,
      args.knownTagKeys,
      args.tagCatalogLoaded
    )
    return {
      viewId,
      label: view.name,
      filters: view.filters,
      activityFilters: savedViewActivityFilters(view),
      problem: deletedTags.length > 0 ? { kind: 'tags-deleted', tags: deletedTags } : null
    }
  })
}
