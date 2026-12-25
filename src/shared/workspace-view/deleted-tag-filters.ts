import { normalizeTagName } from '../worktree-tags/worktree-tag-types'
import type { WorkspaceViewFilters } from './workspace-row-filters'

/**
 * The tags a view filters on that no host lists any more. Only decided once the catalog has
 * loaded, so a tag is never called deleted just because its host has not answered yet.
 */
export function splitDeletedTagFilters(
  filters: WorkspaceViewFilters,
  knownTagKeys: ReadonlySet<string>,
  catalogLoaded: boolean
): { filters: WorkspaceViewFilters; deletedTags: string[] } {
  if (!catalogLoaded || filters.tags.every((tag) => knownTagKeys.has(normalizeTagName(tag)))) {
    return { filters, deletedTags: [] }
  }
  return {
    filters: {
      ...filters,
      tags: filters.tags.filter((tag) => knownTagKeys.has(normalizeTagName(tag)))
    },
    deletedTags: filters.tags.filter((tag) => !knownTagKeys.has(normalizeTagName(tag)))
  }
}
