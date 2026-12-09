import type { GitHubWorkItem } from '../../../shared/github/work-item-types'
import type { GitHubAssignableUser } from '../../../shared/github/pull-request-types'
import type { GitHubOwnerRepo } from '../../../shared/github/pull-request-types'
import {
  getTaskSourceCacheScope,
  type TaskSourceContext
} from '../../../shared/task-source-context'
import {
  deleteLastConfirmedClientValue,
  getConfirmedListSnapshot,
  setConfirmedListSnapshot,
  getLastConfirmedClientValue,
  getTaskPageGitHubMutationQueryKey,
  markTaskPageGitHubFamiliesDirty,
  notifyTaskPageGitHubMutationRegistry,
  setLastConfirmedClientValue,
  taskPageGitHubItemKey
} from './task-page-github-work-item-mutation-registry'

/**
 * A confirmed dialog assignee change would otherwise be lost to a search-lagged
 * Tasks refetch, so record it in the existing assignee snapshot (one login at a
 * time, so overlapping toggles compose) and return the users to patch into the
 * Tasks cache.
 */
export function publishTaskPageGitHubDialogAssigneeChange(args: {
  repoId: string
  itemId: string
  user: GitHubAssignableUser
  assigned: boolean
  baseUsers: readonly GitHubAssignableUser[]
  sourceContext?: TaskSourceContext | null
}): GitHubAssignableUser[] {
  const sourceScope =
    args.sourceContext?.provider === 'github' ? getTaskSourceCacheScope(args.sourceContext) : null
  const current = getConfirmedListSnapshot(sourceScope, args.repoId, args.itemId, 'assignees')
  const login = args.user.login.toLowerCase()
  const kept = (current ?? args.baseUsers).filter((user) => user.login.toLowerCase() !== login)
  const next = args.assigned ? [...kept, args.user] : kept
  setConfirmedListSnapshot(sourceScope, args.repoId, args.itemId, 'assignees', next)
  const queryKey = getTaskPageGitHubMutationQueryKey()
  if (queryKey !== null) {
    markTaskPageGitHubFamiliesDirty(queryKey, taskPageGitHubItemKey(args.repoId, args.itemId), [
      'assignees'
    ])
  }
  notifyTaskPageGitHubMutationRegistry()
  return next
}

function markStateFamilyDirty(repoId: string, itemId: string): void {
  const queryKey = getTaskPageGitHubMutationQueryKey()
  if (queryKey !== null) {
    markTaskPageGitHubFamiliesDirty(queryKey, taskPageGitHubItemKey(repoId, itemId), ['state'])
  }
}

/**
 * Dialog state edits patch `workItemsCache` directly with no pending op, so a
 * search-lagged list refetch (GitHub search index + `gh` URL cache) silently
 * reverted them in the Tasks list (STA-3343). Record the confirmed state in the
 * mutation registry so the list fetch paths re-assert it until search catches
 * up; quiet adopt releases it on match, so external reverts still win.
 */
export function assertTaskPageGitHubDialogStateAuthority(args: {
  repoId: string
  itemId: string
  state: GitHubWorkItem['state']
  sourceContext?: TaskSourceContext | null
  ownerRepo?: GitHubOwnerRepo | null
}): { revert: () => boolean } {
  const sourceScope =
    args.sourceContext?.provider === 'github' ? getTaskSourceCacheScope(args.sourceContext) : null
  const previous = getLastConfirmedClientValue(
    sourceScope,
    args.repoId,
    args.itemId,
    'state',
    args.ownerRepo
  )
  setLastConfirmedClientValue(
    sourceScope,
    args.repoId,
    args.itemId,
    'state',
    args.state,
    args.ownerRepo
  )
  markStateFamilyDirty(args.repoId, args.itemId)
  notifyTaskPageGitHubMutationRegistry()
  return {
    revert: () => {
      const current = getLastConfirmedClientValue(
        sourceScope,
        args.repoId,
        args.itemId,
        'state',
        args.ownerRepo
      )
      // A matching search adopt or newer mutation owns the state now.
      if (current !== args.state) {
        return false
      }
      if (previous === undefined) {
        deleteLastConfirmedClientValue(
          sourceScope,
          args.repoId,
          args.itemId,
          'state',
          args.ownerRepo
        )
      } else {
        setLastConfirmedClientValue(
          sourceScope,
          args.repoId,
          args.itemId,
          'state',
          previous,
          args.ownerRepo
        )
      }
      markStateFamilyDirty(args.repoId, args.itemId)
      notifyTaskPageGitHubMutationRegistry()
      return true
    }
  }
}
