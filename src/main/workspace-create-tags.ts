import { isValidTagName } from '../shared/worktree-tags/worktree-tag-types'
import type { Store } from './persistence'

export type WorkspaceCreateTagStore = { assignWorktreeTags?: Store['assignWorktreeTags'] }

/** Raised only before a create touches the disk, so it proves no workspace was made. */
export class WorkspaceCreateTagsRefusedError extends Error {}

export function assertWorkspaceCreateTags(
  store: WorkspaceCreateTagStore,
  tags: readonly string[] | undefined
): void {
  if (!tags?.length) {
    return
  }
  if (!store.assignWorktreeTags) {
    throw new WorkspaceCreateTagsRefusedError('runtime_unavailable')
  }
  if (!tags.every(isValidTagName)) {
    throw new WorkspaceCreateTagsRefusedError('invalid_tag_name')
  }
}

/** The tags for a new workspace's first metadata write. Unknown names join this host's catalog. */
export function workspaceCreateTagFields(
  store: WorkspaceCreateTagStore,
  tags: readonly string[] | undefined
): { tags?: string[] } {
  return tags?.length && store.assignWorktreeTags
    ? { tags: store.assignWorktreeTags(undefined, { add: tags }) }
    : {}
}
