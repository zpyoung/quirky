import { createHash } from 'node:crypto'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import type { Repo } from '../shared/repo-types'
import type { RemoveWorktreeResult } from '../shared/worktree/create-types'
import { runCapturedFolderArchive, type FolderHookWorkspace } from './folder-workspace-hooks'
import { getEffectiveHooks } from './hooks'

export async function runApprovedFolderArchiveHook({
  repo,
  workspace,
  approvedHash,
  allowFailure
}: {
  repo: Repo
  workspace: FolderHookWorkspace
  approvedHash?: string
  allowFailure?: boolean
}): Promise<RemoveWorktreeResult> {
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    if (approvedHash) {
      throw new Error('The folder archive script must run on the folder’s own host.')
    }
    return repo.hookSettings?.scripts.archive?.trim()
      ? { archiveHookSkipped: { reason: 'skipped' } }
      : {}
  }
  const archive = getEffectiveHooks(repo)?.scripts.archive
  // A boolean alone does not authorize executing a command in the shared folder.
  if (!approvedHash) {
    return archive ? { archiveHookSkipped: { reason: 'skipped' } } : {}
  }
  if (!archive || createHash('sha256').update(archive.trim()).digest('hex') !== approvedHash) {
    throw new Error('The folder archive script changed. Review it before trying again.')
  }
  return runCapturedFolderArchive(repo.path, workspace, archive, allowFailure)
}
