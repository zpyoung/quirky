import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { openAttachedWorkspaceOrStart } from '@/lib/attached-workspace-open'
import { folderWorkspaceToWorktree } from '../../../shared/folder-workspace-worktree'
import {
  findLinearIssueWorkspaceAttachment,
  type LinearIssueAttachmentRef
} from '@/lib/linear-issue-workspace-attachment'

/**
 * Opens the workspace already attached to a Linear issue, or starts a new one.
 * Re-reads worktrees from the store so a workspace created since the last render
 * is still honoured instead of starting a duplicate.
 */
export function openLinearIssueWorkspaceOrStart(
  issue: LinearIssueAttachmentRef,
  startWorkspace: () => void
): 'opened' | 'started' | 'failed' {
  const state = useAppStore.getState()
  return openAttachedWorkspaceOrStart({
    attached: findLinearIssueWorkspaceAttachment(
      [...state.allWorktrees(), ...state.folderWorkspaces.map(folderWorkspaceToWorktree)],
      issue
    ),
    start: startWorkspace,
    failureMessage: translate(
      'auto.lib.linear.issue.workspace.open.4f2c1d8a3b',
      'Unable to open the workspace attached to this issue.'
    )
  })
}
