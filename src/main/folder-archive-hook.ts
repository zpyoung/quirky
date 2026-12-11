import { createHash } from 'node:crypto'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../shared/execution-host'
import type { Repo } from '../shared/repo-types'
import type { RemoveWorktreeResult } from '../shared/worktree/create-types'
import { runCapturedFolderArchive, type FolderHookWorkspace } from './folder-workspace-hooks'
import { getEffectiveHooks } from './hooks'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  type FolderArchiveTarget
} from '../shared/rpc-contract/folder-archive-review'
import { isFolderRepo } from '../shared/repo-kind'
import {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner
} from './worktree-removal-repo-owner'
import type { WorktreeMeta } from '../shared/worktree/meta-types'
import { assertWorkspaceNotHeldForRemoval } from './workspace-cleanup-holds'

export function folderRepoArchiveGuard(
  store: Parameters<typeof resolveWorktreeRemovalRepoOwner>[0] & {
    getWorktreeMeta: (id: string) => WorktreeMeta | undefined
  },
  worktreeId: string,
  repoId: string,
  target: FolderArchiveTarget
): () => Repo {
  return () => {
    const owner = resolveWorktreeRemovalRepoOwner(store, repoId, LOCAL_EXECUTION_HOST_ID)
    if (
      owner.kind !== 'resolved' ||
      !isFolderRepo(owner.repo) ||
      owner.repo.path !== target.folderPath ||
      owner.repo.addedAt !== target.registeredAt ||
      target.projectGroupId !== undefined ||
      !resolveWorktreeRemovalMetadata(store, repoId, worktreeId, LOCAL_EXECUTION_HOST_ID)
    ) {
      throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
    }
    return owner.repo
  }
}

export async function runApprovedFolderArchiveHook({
  repo,
  workspace,
  approvedHash,
  allowFailure,
  assertCurrent,
  assertBeforeArchive
}: {
  repo: Repo
  workspace: FolderHookWorkspace
  approvedHash?: string
  allowFailure?: boolean
  assertCurrent?: () => Repo
  assertBeforeArchive?: () => Promise<void>
}): Promise<RemoveWorktreeResult> {
  if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
    if (approvedHash) {
      throw new Error('The folder archive script must run on the folder’s own host.')
    }
    return repo.hookSettings?.scripts.archive?.trim()
      ? { archiveHookSkipped: { reason: 'skipped' } }
      : {}
  }
  // A boolean alone does not authorize executing a command in the shared folder.
  if (!approvedHash) {
    const archive = getEffectiveHooks(repo)?.scripts.archive
    return archive ? { archiveHookSkipped: { reason: 'skipped' } } : {}
  }
  const assertApproved = (current: Repo): string => {
    const script = getEffectiveHooks(current)?.scripts.archive
    if (!script || createHash('sha256').update(script.trim()).digest('hex') !== approvedHash) {
      throw new Error('The folder archive script changed. Review it before trying again.')
    }
    return script
  }
  return runCapturedFolderArchive(
    repo.path,
    workspace,
    assertApproved(repo),
    allowFailure,
    async () => {
      await assertBeforeArchive?.()
      assertWorkspaceNotHeldForRemoval(workspace.id)
      if (assertCurrent) {
        assertApproved(assertCurrent())
      }
    }
  )
}
