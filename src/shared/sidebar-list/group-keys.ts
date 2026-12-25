import type { Worktree } from '../worktree/types'
import { getWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import { UNGROUPED_PROJECT_GROUP_KEY } from '../project-groups'

export {
  PR_GROUP_ORDER,
  getPRLaneKey,
  type PRGroupKey
} from '../workspace-view/workspace-pr-groups'

export function getProjectGroupHeaderKey(groupId: string | null): string {
  return groupId ? `project-group:${groupId}` : UNGROUPED_PROJECT_GROUP_KEY
}

export const PINNED_GROUP_KEY = 'pinned'

const VIEW_SECTION_KEY_PREFIX = 'view-section:'

/** A section a saved view fills. Its rows are copies: never a drag source, slot or stored place. */
export function getViewSectionKey(viewId: string): string {
  return `${VIEW_SECTION_KEY_PREFIX}${viewId}`
}

export function isViewSectionKey(key: string | undefined): boolean {
  return key?.startsWith(VIEW_SECTION_KEY_PREFIX) === true
}

/** Whether a rendered row key names a section's copy; folder copies carry the section after `@`. */
export function isViewSectionRowKey(rowKey: string): boolean {
  return isViewSectionKey(rowKey) || isViewSectionKey(rowKey.slice(rowKey.lastIndexOf('@') + 1))
}

/** The sections Collapse all folds. */
export function isCollapseAllSectionKey(key: string): boolean {
  return (
    isViewSectionKey(key) ||
    key === PINNED_GROUP_KEY ||
    key.startsWith('pinned:host:') ||
    key.startsWith('repo:') ||
    key.startsWith('project:') ||
    key.startsWith('project-group:')
  )
}

export const ALL_GROUP_KEY = 'all'

export const LINEAGE_GROUP_PREFIX = 'lineage:'

export function getLineageGroupKey(worktreeId: string): string {
  return `${LINEAGE_GROUP_PREFIX}${worktreeId}`
}

export function getWorktreeLineageGroupKey(worktree: Pick<Worktree, 'id' | 'hostId'>): string {
  return getLineageGroupKey(worktree.hostId ? getWorktreeHostIdentity(worktree) : worktree.id)
}
