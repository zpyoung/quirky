import type { RuntimeStore } from '../runtime-store-contract'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { QuirkyRuntimeWithCreateManagedRemoteWorktree } from './workspace-metadata'
import {
  resolveWorktreeRemovalMetadata,
  resolveWorktreeRemovalRepoOwner
} from '../../worktree-removal-repo-owner'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host'
import { finishAcceptedWorktreeRemoval } from '../../worktree-background-removal'
import { preservedBranchCleanupScopeKey } from '../../../shared/preserved-branch-cleanup'
import {
  getRuntimeWorktreeRemovalOptionsKey,
  parseExactWorktreeIdSelector,
  type RemoveManagedWorktreeOptions,
  type RuntimeWorktreeRemovalTarget
} from '../runtime-worktree-selection'
import { withWorktreeSpan } from '../../observability/instrumentation'
import {
  resolveWorktreeRemovalHome,
  resolveWorktreeRemovalRoute
} from '../../worktree-removal-execution-host-route'
import { listWorktreesOnRemovalRoute } from '../worktree-removal-route-listing'
import { isPrunableGitFileWorktree } from '../../worktree-prunable-git-file'
import { findRegisteredWorktreeReleasingDiedAddLock } from '../../died-worktree-add-lock'
import { removeRuntimeUnregisteredWorktree } from '../runtime-unregistered-worktree-removal'
import { assertWorktreeUnlockedForRemoval } from '../../../shared/worktree/removal'
import { formatWorktreeRemovalError } from '../../ipc/worktree-logic'
import { isWindowsAbsolutePathLike } from '../../../shared/cross-platform-path'
import { isLocalRuntimeWorktreePathMissing } from '../runtime-worktree-filesystem'
import { removeStaleLocalWorktreeRegistration } from '../../local-worktree-removal-recovery'
import { getEffectiveHooks } from '../../hooks'
import { cleanupUnusedWorktreePushTargetRemote } from '../../ipc/worktree-remote'
import { removeRuntimeRegisteredLocalWorktree } from '../runtime-registered-local-worktree-removal'
import { removeOrphanOrFolderWorktree } from './workspace-registration-removal'
import { runBeforeWorktreeRemovalHook } from './before-worktree-removal-hook'
import { assertWorkspaceNotHeldForRemoval } from '../../workspace-cleanup-holds'
import { removeCleanupPrunableRegistration } from '../../workspace-cleanup-prunable-registration'
import { findRegisteredDeletableWorktree } from '../../worktree-removal-safety'
import { runSerializedWorktreeRemovalAcceptance } from '../../worktree-removal-acceptance-queue'
import { listWorktreesStrict } from '../../git/worktree'
import {
  assertWorktreeCheckoutIdentity,
  WorktreeCheckoutChangedError
} from '../../worktree-checkout-identity'
import { isFolderRepo } from '../../../shared/repo-kind'
import {
  assertWslMoveWorkspaceWritable,
  isWslMoveSourceHost
} from '../../persistence/moving-wsl-projects/wsl-move-scope-guard'
import { workspaceCleanupReviewCurrent } from '../../workspace-cleanup-removal-review'
import { previewSidebarRemoval, sidebarRemovalCurrent } from '../../sidebar-removal-review'
import { parseWorkspaceKey } from '../../../shared/workspace-scope'
import type { SidebarRemovalReview } from '../../../shared/rpc-contract/sidebar-removal-review'
import type { ResolvedWorktree } from '../runtime-worktree-path-identity'

export abstract class QuirkyRuntimeWithRemoveManagedWorktree extends QuirkyRuntimeWithCreateManagedRemoteWorktree {
  abstract removeWorktreeMetadataAndHistory(
    store: RuntimeStore,
    worktreeId: string,
    hostId?: ExecutionHostId
  ): void
  protected abstract resolveExplicitWorktreeIdScoped(
    worktreeId: string,
    requiredHostId?: ExecutionHostId
  ): Promise<ResolvedWorktree | null>
  protected abstract resolveWorktreeRemovalTarget(
    worktreeSelector: string,
    requiredHostId?: ExecutionHostId
  ): Promise<RuntimeWorktreeRemovalTarget>
  protected abstract joinPendingWorktreeRemoval(
    worktreeId: string,
    options: RemoveManagedWorktreeOptions
  ): Promise<RemoveWorktreeResult> | undefined
  protected abstract purgeRemovedWorktree(
    store: RuntimeStore,
    worktreeId: string,
    repoId: string,
    removalHostId?: ExecutionHostId
  ): void
  protected abstract retryFailedRemoval(
    route: { kind: string },
    target: { id: string; path: string },
    registeredWorktrees: readonly GitWorktreeInfo[],
    options: RemoveManagedWorktreeOptions
  ): Promise<boolean>

  async reviewSidebarRemoval(workspaceId: string): Promise<SidebarRemovalReview> {
    if (!this.store) {
      return { status: 'unavailable' }
    }
    if (parseWorkspaceKey(workspaceId)?.type !== 'folder') {
      const row = await this.resolveExplicitWorktreeIdScoped(
        workspaceId,
        LOCAL_EXECUTION_HOST_ID
      ).catch(() => null)
      if (row?.id !== workspaceId || row.isMainWorktree) {
        return { status: 'unavailable' }
      }
    }
    return previewSidebarRemoval(this.store, workspaceId)
  }

  async removeManagedWorktree(
    worktreeSelector: string,
    options: RemoveManagedWorktreeOptions = {}
  ): Promise<RemoveWorktreeResult & { warning?: string }> {
    const {
      force = false,
      runHooks = false,
      approvedFolderArchiveHash,
      allowUnverifiedPtyStop = false,
      allowFailedArchiveHook = false,
      hostId
    } = options
    if (!this.store) {
      throw new Error('runtime_unavailable')
    }
    const store = this.store
    const cleanupHostId = parseExecutionHostId(hostId)?.id
    if (options.prunableRegistration) {
      const fingerprint = options.prunableRegistration
      const removalTarget = parseExactWorktreeIdSelector(worktreeSelector)
      if (!removalTarget) {
        throw new Error('Missing worktree registration cleanup requires an exact workspace ID.')
      }
      const owner = resolveWorktreeRemovalRepoOwner(store, removalTarget.repoId, cleanupHostId)
      if (
        !options.automaticCleanup ||
        !options.assertCleanupCurrent ||
        force ||
        runHooks ||
        cleanupHostId !== LOCAL_EXECUTION_HOST_ID ||
        owner.kind !== 'resolved' ||
        isFolderRepo(owner.repo)
      ) {
        throw new Error('Could not verify the missing workspace registration on its owner.')
      }
      const repo = owner.repo
      return runSerializedWorktreeRemovalAcceptance(repo.path, async () => {
        const assertOwnerCurrent = () => {
          const current = resolveWorktreeRemovalRepoOwner(store, repo.id, cleanupHostId)
          if (
            current.kind !== 'resolved' ||
            isFolderRepo(current.repo) ||
            current.repo.path !== repo.path ||
            current.repo.addedAt !== repo.addedAt
          ) {
            throw new WorktreeCheckoutChangedError(removalTarget.path)
          }
          options.assertCleanupCurrent?.()
          assertWorkspaceNotHeldForRemoval(removalTarget.id)
          if (this.joinPendingWorktreeRemoval(removalTarget.id, options)) {
            throw new Error(`Worktree deletion already in progress: ${removalTarget.id}`)
          }
        }
        assertOwnerCurrent()
        const rows = await listWorktreesStrict(repo.path, { skipSparseDetection: true })
        const registered = findRegisteredDeletableWorktree(
          repo.path,
          removalTarget.path,
          rows,
          resolveWorktreeRemovalHome(resolveWorktreeRemovalRoute(cleanupHostId))
        )
        if (!registered) {
          throw new WorktreeCheckoutChangedError(removalTarget.path)
        }
        await removeCleanupPrunableRegistration({
          repo,
          worktree: registered,
          fingerprint,
          assertOwnerCurrent
        })
        // No teardown, history/metadata purge, push-target cleanup or export hook on this path.
        this.invalidateResolvedWorktreeCache()
        this.invalidateWorktreeScanCacheForRepo(repo.id)
        this.notifyWorktreesChanged(repo.id)
        return { branchDeleted: false, branchDeleteOutcome: 'skipped' }
      })
    }
    const removalTarget = await this.resolveWorktreeRemovalTarget(worktreeSelector, cleanupHostId)
    const assertSidebarCurrent = options.sidebarRemovalReceipt
      ? sidebarRemovalCurrent(store, removalTarget.id, options.sidebarRemovalReceipt)
      : undefined
    const assertReviewCurrent =
      options.workspaceCleanupReceipt !== undefined
        ? workspaceCleanupReviewCurrent(
            () => {
              const owner = resolveWorktreeRemovalRepoOwner(
                store,
                removalTarget.repoId,
                cleanupHostId
              )
              return owner.kind === 'resolved' ? owner.repo : undefined
            },
            removalTarget.path,
            options.workspaceCleanupReceipt
          )
        : assertSidebarCurrent
    const approvedCheckout = options.mobileRemovalReview?.approvedCheckout
    // The repo row names the host; a caller may omit hostId for a worktree on another host.
    const fenceOwner = resolveWorktreeRemovalRepoOwner(store, removalTarget.repoId, cleanupHostId)
    const fenceHostId =
      fenceOwner.kind === 'resolved' ? getRepoExecutionHostId(fenceOwner.repo) : cleanupHostId
    if (approvedCheckout) {
      if (
        fenceOwner.kind !== 'resolved' ||
        isFolderRepo(fenceOwner.repo) ||
        fenceHostId !== LOCAL_EXECUTION_HOST_ID ||
        fenceOwner.repo.path !== approvedCheckout.repoPath ||
        fenceOwner.repo.addedAt !== approvedCheckout.repoAddedAt
      ) {
        throw new WorktreeCheckoutChangedError(removalTarget.path)
      }
      await assertWorktreeCheckoutIdentity(removalTarget.path, approvedCheckout.identity)
    }
    if (isWslMoveSourceHost(fenceHostId)) {
      assertWslMoveWorkspaceWritable(store, removalTarget.id)
    }
    // Why: a retry or a second client asking while Git still deletes joins that removal.
    const pending = this.joinPendingWorktreeRemoval(removalTarget.id, options)
    if (pending) {
      if (assertReviewCurrent || options.folderArchiveTarget) {
        throw new Error(`Worktree deletion already in progress: ${removalTarget.id}`)
      }
      return options.waitForBackgroundRemoval ? await pending : { removing: true }
    }
    const emitRemoved = (): void =>
      this.emitWorktreeLifecycle({
        kind: 'removed',
        worktreeId: removalTarget.id,
        path: removalTarget.path
      })
    const cleanupScopeKey = preservedBranchCleanupScopeKey({
      worktreeId: removalTarget.id,
      hostId: cleanupHostId
    })
    const optionsKey = getRuntimeWorktreeRemovalOptionsKey({
      force,
      mobileRemovalReview: options.mobileRemovalReview,
      workspaceCleanupReceipt: options.workspaceCleanupReceipt,
      sidebarRemovalReceipt: options.sidebarRemovalReceipt,
      runHooks,
      approvedArchiveHash: options.approvedArchiveHash,
      requireArchiveApproval: options.requireArchiveApproval,
      approvedFolderArchiveHash,
      folderArchiveTarget: options.folderArchiveTarget,
      allowUnverifiedPtyStop,
      allowFailedArchiveHook,
      automaticCleanup: options.automaticCleanup
    })
    const inFlightRemoval = this.removeManagedWorktreeInFlight.get(
      cleanupScopeKey,
      removalTarget.id,
      optionsKey
    )
    if (inFlightRemoval) {
      return options.waitForBackgroundRemoval
        ? finishAcceptedWorktreeRemoval(await inFlightRemoval, removalTarget.id, cleanupHostId)
        : inFlightRemoval
    }
    const removal = (async (): Promise<RemoveWorktreeResult & { warning?: string }> => {
      return withWorktreeSpan({ stage: 'remove', path: removalTarget.path }, async () => {
        assertWorkspaceNotHeldForRemoval(removalTarget.id)
        const repoOwner = resolveWorktreeRemovalRepoOwner(
          store,
          removalTarget.repoId,
          cleanupHostId
        )
        if (repoOwner.kind === 'ambiguous') {
          throw new Error(
            `Workspace identity is ambiguous across hosts: ${removalTarget.id}. Retry with an explicit host.`
          )
        }
        const repo = repoOwner.kind === 'resolved' ? repoOwner.repo : undefined
        const removalHostId = repo ? (cleanupHostId ?? getRepoExecutionHostId(repo)) : cleanupHostId
        if (
          options.automaticCleanup &&
          (!repo || isFolderRepo(repo) || removalHostId !== LOCAL_EXECUTION_HOST_ID)
        ) {
          throw new WorktreeCheckoutChangedError(removalTarget.path)
        }
        if (assertReviewCurrent) {
          await assertReviewCurrent()
        }
        const purgeRemovedWorktree = (): void =>
          this.purgeRemovedWorktree(store, removalTarget.id, removalTarget.repoId, removalHostId)
        const orphanOrFolderResult = await removeOrphanOrFolderWorktree({
          runtime: this,
          store,
          removalTarget,
          cleanupHostId,
          removalHostId,
          repo,
          approvedFolderArchiveHash: runHooks ? approvedFolderArchiveHash : undefined,
          folderArchiveTarget: options.folderArchiveTarget,
          allowFailedArchiveHook,
          assertSidebarCurrent
        })
        if (orphanOrFolderResult) {
          return orphanOrFolderResult
        }
        await runBeforeWorktreeRemovalHook({
          worktreeId: removalTarget.id,
          hostId: removalHostId ?? LOCAL_EXECUTION_HOST_ID,
          path: removalTarget.path
        })
        // One host for the whole removal. Listing on a different host from the one the prune and
        // the delete use is how an `executionHostId: 'ssh:*'`-only row got listed remotely and
        // deleted here; the route refuses rather than falling back to this machine.
        // The helper returns for missing/folder repos; this path has a tracked repo and its host.
        const route = resolveWorktreeRemovalRoute(removalHostId!)
        const { localWorktreeGitOptions, registeredWorktrees } = await listWorktreesOnRemovalRoute(
          route,
          repo!,
          this.requireStore()
        )
        const removedMeta = resolveWorktreeRemovalMetadata(
          store,
          removalTarget.repoId,
          removalTarget.id,
          removalHostId!
        )
        const removedPushTarget = removedMeta?.pushTarget ?? removalTarget.pushTarget
        const home = resolveWorktreeRemovalHome(route)
        const registeredWorktree = options.automaticCleanup
          ? findRegisteredDeletableWorktree(
              repo!.path,
              removalTarget.path,
              registeredWorktrees,
              home
            )
          : await findRegisteredWorktreeReleasingDiedAddLock(
              repo!.path,
              removalTarget.path,
              registeredWorktrees,
              home,
              localWorktreeGitOptions
            )
        if (
          (approvedCheckout || assertReviewCurrent || options.automaticCleanup) &&
          !registeredWorktree
        ) {
          throw new WorktreeCheckoutChangedError(removalTarget.path)
        }
        if (
          !options.automaticCleanup &&
          !assertReviewCurrent &&
          (await this.retryFailedRemoval(route, removalTarget, registeredWorktrees, options))
        ) {
          return { removing: true }
        }
        if (!registeredWorktree) {
          return removeRuntimeUnregisteredWorktree({
            repo: repo!,
            target: removalTarget,
            registeredWorktrees,
            removedMeta,
            removedPushTarget,
            force,
            allowUnverifiedPtyStop,
            route,
            localOptions: localWorktreeGitOptions,
            store,
            acquireWatcherRemoval: this.acquireFileWatcherRemoval,
            stopPtys: (worktreeId, allowUnverifiedPtyStop) =>
              this.stopPtysForDestructiveWorktreeRemoval(worktreeId, {
                allowUnverifiedStop: allowUnverifiedPtyStop
              }),
            finishRemoval: () => {
              this.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
              purgeRemovedWorktree()
              this.notifyWorktreesChanged(repo!.id)
            }
          })
        }
        const canonicalWorktreePath = registeredWorktree.path
        if (options.automaticCleanup && registeredWorktree.prunable) {
          throw new WorktreeCheckoutChangedError(canonicalWorktreePath)
        }
        const deleteBranch = removedMeta?.preserveBranchOnDelete !== true
        try {
          assertWorktreeUnlockedForRemoval(registeredWorktree)
        } catch (error) {
          throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, force))
        }
        if (
          (await isPrunableGitFileWorktree(registeredWorktree, localWorktreeGitOptions)) ||
          ((registeredWorktree.prunable === true ||
            (force === true &&
              process.platform === 'win32' &&
              (isWindowsAbsolutePathLike(canonicalWorktreePath) ||
                !!localWorktreeGitOptions.wslDistro) &&
              removedMeta)) &&
            (await isLocalRuntimeWorktreePathMissing(
              canonicalWorktreePath,
              localWorktreeGitOptions
            )))
        ) {
          if (assertReviewCurrent || options.automaticCleanup) {
            throw new WorktreeCheckoutChangedError(canonicalWorktreePath)
          }
          const removalResult = await removeStaleLocalWorktreeRegistration({
            canonicalWorktreePath,
            repoPath: repo!.path,
            localWorktreeGitOptions,
            registeredWorktree,
            deleteBranch
          })
          await cleanupUnusedWorktreePushTargetRemote(
            repo!.path,
            removalTarget.id,
            removedPushTarget,
            store,
            localWorktreeGitOptions
          )
          this.preservedBranchCleanup.remember(
            removalTarget.id,
            cleanupHostId,
            removalResult,
            registeredWorktree.head,
            removedPushTarget
          )
          purgeRemovedWorktree()
          this.notifyWorktreesChanged(repo!.id)
          return getEffectiveHooks(repo!)?.scripts.archive
            ? { ...removalResult, archiveHookSkipped: { reason: 'checkout-missing' as const } }
            : (removalResult ?? {})
        }
        return removeRuntimeRegisteredLocalWorktree({
          repo: repo!,
          target: removalTarget,
          registeredWorktree,
          removedPushTarget,
          store,
          localOptions: localWorktreeGitOptions,
          hasLocalOptions: Object.keys(localWorktreeGitOptions).length > 0,
          force,
          mobileRemovalReview: options.mobileRemovalReview,
          assertReviewCurrent,
          runHooks,
          approvedArchiveHash: options.approvedArchiveHash,
          requireArchiveApproval: options.requireArchiveApproval,
          allowFailedArchiveHook,
          allowUnverifiedPtyStop,
          deleteBranch,
          acquireWatcherRemoval: this.acquireFileWatcherRemoval,
          stopPtys: () =>
            this.stopPtysForDestructiveWorktreeRemoval(removalTarget.id, {
              allowUnverifiedStop: allowUnverifiedPtyStop
            }),
          closeWatchers: (path) => this.closeFileWatchersForRemoval(path),
          preserveBranchHead: (result, fallbackHead) =>
            this.preservedBranchCleanup.preserveHead(result, fallbackHead),
          finishRemoval: (result, rememberBranch, fallbackHead) => {
            if (rememberBranch) {
              this.preservedBranchCleanup.remember(
                removalTarget.id,
                cleanupHostId,
                result,
                fallbackHead,
                removedPushTarget
              )
            } else {
              this.preservedBranchCleanup.delete(removalTarget.id, cleanupHostId)
            }
            purgeRemovedWorktree()
          },
          onRemoved: emitRemoved,
          publish: () => this.publishWorktreeRemovalChange(repo!.id)
        })
      })
    })()
    this.removeManagedWorktreeInFlight.track(cleanupScopeKey, optionsKey, removal)
    try {
      const accepted = await removal
      // A background removal emits this when Git finishes instead.
      if (!accepted.removing) {
        emitRemoved()
      }
      return options.waitForBackgroundRemoval
        ? finishAcceptedWorktreeRemoval(accepted, removalTarget.id, cleanupHostId)
        : accepted
    } finally {
      this.removeManagedWorktreeInFlight.release(cleanupScopeKey, removal)
    }
  }
}
