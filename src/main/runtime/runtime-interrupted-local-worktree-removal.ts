import type { RemoveWorktreeResult } from '../../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import type { RuntimeStore } from './runtime-store-contract'
import { isFolderRepo } from '../../shared/repo-kind'
import {
  releaseStartupRemovalFence,
  type BackgroundWorktreeRemovalJob
} from '../worktree-background-removal'
import {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner
} from '../worktree-removal-repo-owner'
import type { RuntimePreservedBranchCleanup } from './runtime-preserved-branch-cleanup'
import { listWorktreesStrict } from '../git/worktree'
import { cleanupUnusedWorktreePushTargetRemote } from '../ipc/worktree-remote'
import { finishUnregisteredWorktreeRemoval } from '../git/worktree-removal'
import { getErrorCode, normalizeLocalBranchRef } from '../git/worktree-operation-options'
import { areWorktreePathsEqual } from '../git/worktree-path-comparison'
import { getLocalProjectWorktreeGitOptions } from '../project-runtime-git-options'
import { findRegisteredDeletableWorktree } from '../worktree-removal-safety'
import {
  assertOnlyRemovalLeftoverAtPath,
  assertUnregisteredCheckoutGone,
  differentCheckoutAtPathError,
  RemovalLeftoverInUseError,
  removeUnregisteredRemovalLeftover
} from '../worktree-removal-leftover'
import { CLIENT_REMOVAL_HOME, getPathOps } from '../worktree-removal-home-guard'
import { removePrunableWorktreeRegistration } from '../git/prunable-worktree-registration-removal'
import {
  getLocalWorktreePathAccess,
  toLocalWorktreeRuntimePath,
  type LocalWorktreeFilesystemOptions
} from '../local-worktree-filesystem'
import type { WorktreeRemovalRecord } from '../worktree-removal-records'
import { assertWorktreeCheckoutIdentity, directoryIdentity } from '../worktree-checkout-identity'
import { assertWorkspaceNotHeldForRemoval } from '../workspace-cleanup-holds'
import {
  cleanupRemovedWorktreePushTarget,
  finishRuntimeLocalWorktreeRemoval,
  type RuntimeLocalWorktreeRemovalFinishArgs
} from './runtime-registered-local-worktree-removal'

type InterruptedWorktreeRemovalHost = {
  store: RuntimeStore
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  closeWatchers: (path: string) => Promise<void>
  preservedBranchCleanup: Pick<RuntimePreservedBranchCleanup, 'preserveHead' | 'remember'>
  /** A retry's teardown: terminals opened in the folder before the user removed it. */
  stopPtys?: () => Promise<void>
  /** A retry's leftover: identity of the folder the failed delete left, which Delete removes. */
  leftover?: string
  /** Drops the worktree's host state (metadata, history, caches), as every removal path does. */
  purge: (record: WorktreeRemovalRecord) => void
  onRemoved: (record: WorktreeRemovalRecord) => void
  publish: (repoId: string) => void
}

/** The background job that finishes one interrupted removal on this host. */
export function interruptedLocalWorktreeRemovalJob(
  record: WorktreeRemovalRecord,
  host: InterruptedWorktreeRemovalHost
): BackgroundWorktreeRemovalJob {
  const resolveRemovedPushTarget = () =>
    resolveWorktreeRemovalMetadata(
      host.store,
      record.repoId,
      record.worktreeId,
      LOCAL_EXECUTION_HOST_ID
    )?.pushTarget
  let gitDeletingCheckout = false
  return {
    run: async (stopSignal) => {
      const removedPushTarget = resolveRemovedPushTarget()
      const result = await finishInterruptedLocalWorktreeRemoval({
        record,
        onGitDelete: () => {
          gitDeletingCheckout = true
        },
        store: host.store,
        stopSignal,
        removedPushTarget,
        acquireWatcherRemoval: (path) => {
          // Why same tick: the gate takes over the loading fence's path with no gap for a spawn.
          releaseStartupRemovalFence(record.worktreeId)
          return host.acquireWatcherRemoval(path)
        },
        closeWatchers: host.closeWatchers,
        stopPtys: host.stopPtys,
        leftover: record.stagingId ? record.checkoutIdentity?.directory : host.leftover,
        preserveBranchHead: (result, fallbackHead) =>
          host.preservedBranchCleanup.preserveHead(result, fallbackHead),
        // remember() clears the cleanup target when no branch was preserved.
        finishRemoval: (result, _rememberBranch, fallbackHead) => {
          host.preservedBranchCleanup.remember(
            record.worktreeId,
            undefined,
            result,
            fallbackHead,
            removedPushTarget
          )
          host.purge(record)
        }
      })
      host.onRemoved(record)
      return result
    },
    publish: () => host.publish(record.repoId),
    failureLeavesOwnLeftover: (error) =>
      gitDeletingCheckout || error instanceof RemovalLeftoverInUseError,
    cleanupPushTargetRemote: async () => {
      const repo = currentRemovalRepo(host.store, record)
      if (repo) {
        await cleanupUnusedWorktreePushTargetRemote(
          repo.path,
          record.worktreeId,
          resolveRemovedPushTarget(),
          host.store,
          getLocalProjectWorktreeGitOptions(host.store, repo)
        )
      }
    }
  }
}

type InterruptedLocalWorktreeRemovalArgs = Pick<
  RuntimeLocalWorktreeRemovalFinishArgs,
  'removedPushTarget' | 'closeWatchers' | 'preserveBranchHead' | 'finishRemoval'
> & {
  store: RuntimeStore
  record: WorktreeRemovalRecord
  acquireWatcherRemoval: (path: string) => Promise<{ finish: (removed: boolean) => Promise<void> }>
  stopPtys?: () => Promise<void>
  leftover: string | undefined
  onGitDelete: () => void
  stopSignal: AbortSignal
}

function currentRemovalRepo(store: RuntimeStore, record: WorktreeRemovalRecord) {
  const owner = resolveWorktreeRemovalRepoOwner(store, record.repoId, LOCAL_EXECUTION_HOST_ID)
  if (owner.kind === 'missing' && !store.getRepos().some(({ id }) => id === record.repoId)) {
    return undefined
  }
  if (
    owner.kind !== 'resolved' ||
    isFolderRepo(owner.repo) ||
    owner.repo.connectionId ||
    !areWorktreePathsEqual(owner.repo.path, record.repoPath) ||
    (record.repoAddedAt !== undefined && owner.repo.addedAt !== record.repoAddedAt)
  ) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  return owner.repo
}

/**
 * Finishes a removal a quit or crash interrupted, or a failed one whose folder the user removed.
 * What is left comes from Git and disk, not the record: a checkout Git registers is deleted by Git
 * with the recorded choices, or only unregistered when its `.git` is gone; a folder Git no longer
 * registers is refused unless it is the recorded leftover of a failed delete, which a retry deletes;
 * with the folder gone, the rest of the delete finishes.
 */
async function finishInterruptedLocalWorktreeRemoval(
  args: InterruptedLocalWorktreeRemovalArgs
): Promise<RemoveWorktreeResult> {
  const { record, store } = args
  const repo = currentRemovalRepo(store, record)
  if (!repo) {
    console.warn(`[worktrees] dropping removal of ${record.worktreePath}: its repo is gone`)
    return {}
  }
  const assertOwnerAndHolds = (): void => {
    if (currentRemovalRepo(store, record)?.addedAt !== repo.addedAt) {
      throw differentCheckoutAtPathError(record.worktreePath)
    }
    assertWorkspaceNotHeldForRemoval(record.worktreeId)
  }
  assertOwnerAndHolds()
  const localOptions = getLocalProjectWorktreeGitOptions(store, repo)
  const finishArgs: RuntimeLocalWorktreeRemovalFinishArgs = {
    store,
    removedPushTarget: args.removedPushTarget,
    closeWatchers: args.closeWatchers,
    preserveBranchHead: args.preserveBranchHead,
    finishRemoval: args.finishRemoval,
    repo,
    localOptions,
    force: record.force,
    deleteBranch: record.deleteBranch,
    checkoutIdentity: record.checkoutIdentity,
    assertRemovalCurrent: assertOwnerAndHolds,
    target: { id: record.worktreeId }
  }
  const worktrees = await listWorktreesStrict(repo.path, localOptions)
  if (record.force && !record.head) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  const registered = worktrees.some((worktree) =>
    areWorktreePathsEqual(worktree.path, record.worktreePath)
  )
  let deletable = registered
    ? findRegisteredDeletableWorktree(
        repo.path,
        record.worktreePath,
        worktrees,
        CLIENT_REMOVAL_HOME
      )
    : undefined
  if (registered && (!deletable || record.stagingId)) {
    throw new Error(
      `Worktree registration changed during deletion: ${record.worktreePath}. Retry deletion.`
    )
  }
  if (deletable && !isRecordedCheckout(deletable, record)) {
    throw differentCheckoutAtPathError(record.worktreePath)
  }
  if (deletable && (await isCheckoutMissingGitLink(deletable.path, localOptions))) {
    if (
      !record.checkoutIdentity ||
      (await directoryIdentity(deletable.path)) !== record.checkoutIdentity.directory
    ) {
      throw differentCheckoutAtPathError(record.worktreePath)
    }
    assertOwnerAndHolds()
    // Git can neither remove nor validate a checkout whose `.git` it deleted first; unregister only
    // this worktree, keeping every file the checks below still need to judge.
    await removePrunableWorktreeRegistration(repo.path, deletable.path, {
      ...localOptions,
      force: record.force,
      checkoutIdentity: record.checkoutIdentity
    })
    deletable = undefined
  }
  if (deletable) {
    if (!record.checkoutIdentity?.marker) {
      throw differentCheckoutAtPathError(record.worktreePath)
    }
    await assertWorktreeCheckoutIdentity(deletable.path, record.checkoutIdentity)
  }
  // Only where Git did the removal itself: a checkout it merely unregistered above keeps its files.
  const leftover = registered ? undefined : args.leftover
  // Before the teardown, so a refused folder keeps its terminals and watchers.
  if (!deletable) {
    await (leftover
      ? assertOnlyRemovalLeftoverAtPath(record, leftover, worktrees)
      : assertUnregisteredCheckoutGone(record.worktreePath, worktrees))
  }
  const gate = await args.acquireWatcherRemoval(record.worktreePath)
  if (args.stopPtys) {
    try {
      await args.stopPtys()
    } catch (error) {
      await gate.finish(false)
      throw error
    }
  }
  if (deletable) {
    args.onGitDelete()
    return finishRuntimeLocalWorktreeRemoval(finishArgs, deletable, gate, args.stopSignal)
  }
  let result: RemoveWorktreeResult
  let removed = false
  try {
    assertOwnerAndHolds()
    if (leftover) {
      // Listed again: a worktree registered inside the folder during the teardown would go with it.
      await removeUnregisteredRemovalLeftover(
        record,
        leftover,
        await listWorktreesStrict(repo.path, localOptions),
        assertOwnerAndHolds
      )
    }
    result = await finishUnregisteredWorktreeRemoval(
      repo.path,
      record.worktreePath,
      record.branch ? { name: record.branch, head: record.head } : null,
      // Again after the teardown's waits: a folder may have appeared at the path meanwhile.
      async () => {
        await assertUnregisteredCheckoutGone(record.worktreePath)
        assertOwnerAndHolds()
      },
      { ...localOptions, deleteBranch: record.deleteBranch }
    )
    removed = true
  } finally {
    await gate.finish(removed)
  }
  await cleanupRemovedWorktreePushTarget(finishArgs)
  args.finishRemoval(result, true, record.head)
  return result
}

/** A checkout folder still on disk whose `.git` link is gone. */
async function isCheckoutMissingGitLink(
  checkoutPath: string,
  options: LocalWorktreeFilesystemOptions
): Promise<boolean> {
  const { statPath } = getLocalWorktreePathAccess(options)
  const stat = (path: string) => statPath(toLocalWorktreeRuntimePath(path, options))
  try {
    await stat(checkoutPath)
  } catch {
    // Git removes a registration whose folder is gone; other errors are Git's to report.
    return false
  }
  try {
    await stat(getPathOps(checkoutPath).join(checkoutPath, '.git'))
    return false
  } catch (error) {
    return getErrorCode(error) === 'ENOENT'
  }
}

function isRecordedCheckout(worktree: GitWorktreeInfo, record: WorktreeRemovalRecord): boolean {
  return (
    normalizeLocalBranchRef(worktree.branch) === record.branch &&
    (record.head ? worktree.head === record.head : !record.force)
  )
}
