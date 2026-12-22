import { useCallback, useMemo } from 'react'
import { translate } from '@/i18n/i18n'
import { openAttachedWorkspaceOrStart } from '@/lib/attached-workspace-open'
import { findGithubWorkItemWorkspaceAttachment } from '@/lib/github-work-item-workspace-attachment'
import { getWorktreeAttachmentLabel } from '@/lib/worktree-attachment-label'
import { useAppStore } from '@/store'
import { useAllWorktrees } from '@/store/selectors'
import type { GitHubWorkItem } from '../../../../../shared/github/work-item-types'
import type { Worktree } from '../../../../../shared/worktree/types'

/** Opens the workspace attached to an issue or pull request, or starts one when none is. */
export function openGitHubWorkItemWorkspaceOrStart(
  item: GitHubWorkItem,
  repoId: string | null,
  start: () => void
): ReturnType<typeof openAttachedWorkspaceOrStart> {
  return openAttachedWorkspaceOrStart({
    attached: findGithubWorkItemWorkspaceAttachment(
      useAppStore.getState().allWorktrees(),
      repoId,
      item.type,
      item.number,
      item.url
    ),
    start,
    failureMessage:
      item.type === 'pr'
        ? translate(
            'auto.components.TaskPage.534a9c6017',
            'Unable to open the workspace attached to this pull request.'
          )
        : translate(
            'auto.components.TaskPage.585dba2989',
            'Unable to open the workspace attached to this issue.'
          )
  })
}

export function useGitHubAttachedWorkspace(
  item: GitHubWorkItem | null,
  repoId: string | null,
  onUse: (item: GitHubWorkItem) => void
): {
  attachedWorkspace: Worktree | null
  attachedWorkspaceLabel: string | null
  startWorkspace: () => void
  openOrStartWorkspace: () => void
} {
  const allWorktrees = useAllWorktrees()
  const attachedWorkspace = useMemo(
    () =>
      item
        ? findGithubWorkItemWorkspaceAttachment(
            allWorktrees,
            repoId,
            item.type,
            item.number,
            item.url
          )
        : null,
    [allWorktrees, item, repoId]
  )
  const startWorkspace = useCallback((): void => {
    if (item) {
      onUse(repoId && repoId !== item.repoId ? { ...item, repoId } : item)
    }
  }, [item, onUse, repoId])
  const openOrStartWorkspace = useCallback((): void => {
    if (item) {
      openGitHubWorkItemWorkspaceOrStart(item, repoId, startWorkspace)
    }
  }, [item, repoId, startWorkspace])

  return {
    attachedWorkspace,
    attachedWorkspaceLabel: attachedWorkspace
      ? getWorktreeAttachmentLabel(attachedWorkspace)
      : null,
    startWorkspace,
    openOrStartWorkspace
  }
}
