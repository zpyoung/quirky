// Why: after the first-work branch+display rename, the worktree's on-disk folder
// still carries its creature name (e.g. `cunner`), which is confusing once the
// branch reads `worktree-creation-spinner`. This module aligns the folder with
// the new branch leaf via `git worktree move`, then migrates Quirky's path-derived
// worktree identity so meta, tabs, and the live PTY session carry over. It is
// best-effort and local-only — remote/Windows/locked/dest-taken all degrade to
// "folder kept" without disturbing the rename that already succeeded.
import type { Repo } from '../../shared/repo-types'
import {
  FOLDER_WORKSPACE_INSTANCE_SEPARATOR,
  getRepoIdFromWorktreeId,
  splitWorktreeIdForFilesystem
} from '../../shared/worktree/id'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { planWorktreeFolderRename } from '../ipc/worktree-folder-rename-target'
import { computeWorktreePath } from '../ipc/worktree-logic'
import { sharedWorkerRouter } from '../local-modules/worker-router'
import {
  planWorktreeFolderRenameRouted,
  worktreeFolderRenamePlanService
} from '../local-modules/services/worktree-folder-rename-plan-service'
import { hostWorktreeTargetForRepo } from '../persistence/host-qualified-worktree-meta'
import type { HostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'

export type FirstWorkFolderRenameDeps = {
  getRepo: (repoId: string) => Repo | undefined
  getSettings: () => Parameters<typeof planWorktreeFolderRename>[0]['settings']
  /** Re-key all worktreeId-keyed state from the old (path-derived) id to the new. */
  migrateWorktreeIdentity: (target: HostWorktreeTarget, newWorktreeId: string) => void
  /** Invalidate caches + tell the renderer the worktree's id changed (old->new) so
   *  it re-keys its state instead of treating the rename as a deletion. */
  notifyWorktreeRenamed: (repoId: string, oldWorktreeId: string, newWorktreeId: string) => void
  /** True when the path already exists — git worktree move refuses a taken dest. */
  pathExists: (path: string) => Promise<boolean>
  moveWorktree: (repoPath: string, oldPath: string, newPath: string) => Promise<void>
}

type FolderRenameArgs = Parameters<typeof planWorktreeFolderRename>[0]

/**
 * Same plan as `planWorktreeFolderRename`, decided by the folder-rename service while a
 * generation serves it. The destination path always comes from the installed path rules.
 */
async function planFolderRename(
  args: FolderRenameArgs
): Promise<ReturnType<typeof planWorktreeFolderRename>> {
  if (!sharedWorkerRouter().hasActiveService(worktreeFolderRenamePlanService)) {
    return planWorktreeFolderRename(args)
  }
  let newPath: string
  try {
    newPath = computeWorktreePath(args.newLeaf, args.repoPath, args.settings)
  } catch {
    return planWorktreeFolderRename(args)
  }
  const { plan } = await planWorktreeFolderRenameRouted({
    repoId: args.repoId,
    oldWorktreePath: args.oldWorktreePath,
    worktreeIdSuffix: args.worktreeIdSuffix,
    newPath,
    platform: args.platform,
    isRemote: args.isRemote
  })
  return plan
}

/**
 * Rename a worktree's folder to match its work-derived branch leaf. Returns true
 * only when the folder was actually moved; false (folder kept) for every skip or
 * graceful-degrade case. Throws only on an unexpected git failure mid-move — the
 * caller swallows it so the branch/display rename is never undone.
 */
export async function renameWorktreeFolderOnFirstWork(
  worktreeId: string,
  newLeaf: string,
  deps: FirstWorkFolderRenameDeps
): Promise<boolean> {
  const repo = deps.getRepo(getRepoIdFromWorktreeId(worktreeId))
  // Why: oldWorktreePath feeds an on-disk folder move. Resolve the synthetic
  // `::workspace:<uuid>` suffix to the backing folder; identity is migrated
  // separately via the untouched worktreeId.
  const parsed = splitWorktreeIdForFilesystem(worktreeId)
  if (!repo || !parsed) {
    return false
  }
  const plan = await planFolderRename({
    repoId: repo.id,
    repoPath: repo.path,
    oldWorktreePath: parsed.worktreePath,
    worktreeIdSuffix: worktreeId.includes(FOLDER_WORKSPACE_INSTANCE_SEPARATOR)
      ? `${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}${worktreeId.split(FOLDER_WORKSPACE_INSTANCE_SEPARATOR).at(-1)}`
      : undefined,
    newLeaf,
    settings: deps.getSettings(),
    platform: process.platform,
    isRemote: getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
  })
  if (!plan) {
    return false
  }
  if (await deps.pathExists(plan.newPath)) {
    return false
  }
  await deps.moveWorktree(repo.path, plan.oldPath, plan.newPath)
  // Order: move first (point of no return), then re-key identity synchronously so
  // nothing interleaves before the worktree's state is re-bound to the new id.
  deps.migrateWorktreeIdentity(hostWorktreeTargetForRepo(worktreeId, repo), plan.newWorktreeId)
  deps.notifyWorktreeRenamed(repo.id, worktreeId, plan.newWorktreeId)
  return true
}
