import type { WorktreeTagMutation } from '../../shared/worktree-tags/worktree-tag-types'
import type { RuntimeStore } from './runtime-store-contract'

/** The `tags` write a mutation makes on a record holding `current`; nothing when it changes none. */
export function assignedTagFields(
  store: Pick<RuntimeStore, 'assignWorktreeTags'>,
  current: readonly string[] | undefined,
  { addTags, removeTags }: WorktreeTagMutation
): { tags?: string[] } {
  if (!addTags?.length && !removeTags?.length) {
    return {}
  }
  if (!store.assignWorktreeTags) {
    throw new Error('runtime_unavailable')
  }
  return { tags: store.assignWorktreeTags(current, { add: addTags, remove: removeTags }) }
}
