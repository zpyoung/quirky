import type { PersistedUIState } from '../../../shared/persisted-ui-state-types'
import { splitDeletedTagFilters } from '../../../shared/workspace-view/deleted-tag-filters'
import { resolveEffectiveWorkspaceView } from '../../../shared/workspace-view/effective-workspace-view'
import { NO_WORKSPACE_ROW_FILTERS } from '../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewSummary } from '../../../shared/workspace-view/workspace-view-listing'
import {
  ALL_WORKSPACE_VIEW_ID,
  BUILTIN_NEEDS_YOU_VIEW_ID
} from '../../../shared/workspace-view/workspace-view-ui'
import { normalizeTagName } from '../../../shared/worktree-tags/worktree-tag-types'
import { PublicRpcError } from '../rpc/public-rpc-error'

export type WorkspaceViewCatalogInputs = {
  ui: Pick<PersistedUIState, 'savedWorkspaceViews' | 'hiddenBuiltinViews' | 'groupBy' | 'sortBy'>
  hostTagNames: readonly string[]
  /** Whether a tag this host lacks may still exist on a server paired with it. */
  tagsMayLiveElsewhere: boolean
}

/** All, Needs you and the saved views in their saved order. */
export function buildWorkspaceViewCatalog(
  inputs: WorkspaceViewCatalogInputs
): WorkspaceViewSummary[] {
  const { ui } = inputs
  const savedViews = ui.savedWorkspaceViews ?? []
  const hostTags = new Set(inputs.hostTagNames.map(normalizeTagName))
  const summarize = (id: string, name: string, starred: boolean): WorkspaceViewSummary => {
    // Why no persisted filters: on All they are unsaved edits, some private to the host's window.
    const { kind, filters, activityFilters, groupBy, sortBy } = resolveEffectiveWorkspaceView(
      id,
      { filters: NO_WORKSPACE_ROW_FILTERS, groupBy: ui.groupBy, sortBy: ui.sortBy, savedViews },
      {}
    )
    const resolved = splitDeletedTagFilters(filters, hostTags, !inputs.tagsMayLiveElsewhere)
    return {
      id,
      name,
      kind,
      starred,
      filters: resolved.filters,
      activityFilters,
      groupBy,
      sortBy,
      deletedTags: resolved.deletedTags,
      unresolvedTags: resolved.filters.tags.filter((tag) => !hostTags.has(normalizeTagName(tag)))
    }
  }
  return [
    summarize(ALL_WORKSPACE_VIEW_ID, 'All', true),
    summarize(
      BUILTIN_NEEDS_YOU_VIEW_ID,
      'Needs you',
      ui.hiddenBuiltinViews?.includes(BUILTIN_NEEDS_YOU_VIEW_ID) !== true
    ),
    ...savedViews.map((view) => summarize(view.id, view.name, view.starred))
  ]
}

const LIST_VIEWS_STEP = {
  command: 'quirky view list',
  why: 'See the views saved on this host and their ids'
}

/** An exact id wins; a name matches case-insensitively and must belong to one view. */
export function selectWorkspaceView(
  views: readonly WorkspaceViewSummary[],
  selector: string
): WorkspaceViewSummary {
  const byId = views.find((view) => view.id === selector)
  if (byId) {
    return byId
  }
  const wanted = selector.trim().toLowerCase()
  const matches = views.filter((view) => view.name.toLowerCase() === wanted)
  const [match] = matches
  if (!match) {
    throw new PublicRpcError(
      'not_found',
      'view_not_found',
      [LIST_VIEWS_STEP],
      undefined,
      `No view on this host has the id or name "${selector}".`
    )
  }
  if (matches.length > 1) {
    throw new PublicRpcError(
      'conflict',
      'view_ambiguous',
      [LIST_VIEWS_STEP],
      { views: matches.map(({ id, name }) => ({ id, name })) },
      `${matches.length} views on this host are named "${selector}". Pass one of their ids: ${matches.map(({ id }) => id).join(', ')}.`
    )
  }
  return match
}
