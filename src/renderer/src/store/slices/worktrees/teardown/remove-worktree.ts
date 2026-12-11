import type { WorktreeSlice } from '../../worktree-helpers'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { RemoveWorktreeResult } from '../../../../../../shared/worktree/create-types'
import { getRepoIdFromWorktreeId } from '../../worktree-helpers'
import { parseExecutionHostId } from '../../../../../../shared/execution-host'
import {
  approveSharedFolderArchive,
  confirmSharedFolderArchive,
  ensureHooksConfirmed
} from '@/lib/ensure-hooks-confirmed'
import { isFolderRepo } from '../../../../../../shared/repo-kind'
import { findRepoOnHost } from '../../repo-host-identity'
import { runtimeTargetForOwnerEnvironment } from '../../../../runtime/runtime-client-target'
import { forgetHugeRepoWarningDismissalsForWorktrees } from '@/lib/source-control-huge-repo-warning-dismissals'
import { forgetWorktreeSleepIntent } from '@/lib/worktree-sleep-intent'
import { readIpcErrorDetail } from '@/lib/ipc-error'
import { isArchiveHookRemovalError } from '../../../../../../shared/worktree/archive-hook-removal-gate'
import {
  resolveWorktreeOperationRouteResult,
  resolveWorktreeOperationRouteResultForHost
} from '@/lib/worktree-operation-route'
import {
  beginHostQualifiedRemoval,
  completeSameIdHostScopedRemoval,
  findWorktreeOnConfirmedHost,
  prepareHostScopedRemovalCompletion,
  refuseUnprovableRemoteHostRouting
} from './host-qualified-worktree-removal'
import { resolveSameIdSurvivingHostId } from './host-qualified-worktree-row-removal'
import {
  classifyWorktreeForceDeleteReason,
  getLockedWorktreeRemovalReason,
  isLockedWorktreeRemovalError
} from '../../../../../../shared/worktree/removal'
import { preservedBranchCleanupKey } from '../../../../../../shared/preserved-branch-cleanup'
import { getWorktreeDeleteStateKey } from './worktree-delete-state'
import { pruneHostedReviewLinkMutationGenerations } from '../metadata/hosted-review-link-mutation'
import { rememberAuthoritativelyRemovedWorktrees } from '../listing/authoritative-worktree-removal-memory'
import { preservedBranchRuntimeTargetByCleanupKey } from './preserved-branch-cleanup-target'
import {
  isRuntimeRepoNotFoundError,
  isRuntimeSelectorNotFoundError
} from '../listing/runtime-worktree-rpc-errors'
import { recordRemovedWorktreeSnapshotPrune } from './removed-worktree-snapshot-prune'
import { clearSessionCommitDraftForWorktree } from '@/lib/source-control-commit-draft-session'
import { dispatchWorktreeRemoval } from './dispatch-worktree-removal'
import { tearDownRemovedWorktreeRendererState } from './removed-worktree-renderer-teardown'
import { captureWorktreeStateBeforeRemoval } from './worktree-state-before-removal'
import { resolveWorktreeRemovalPreference } from './worktree-removal-preference'
import { completePreservedBranchCleanup } from './complete-preserved-branch-cleanup'
import { warnIfArchiveHookDidNotRun } from './archive-hook-warning-toast'
import { callRuntimeRpc } from '../../../../runtime/runtime-rpc-client'
import {
  pinFolderArchiveOwner,
  type FolderArchiveOwnerPin
} from '../../../../runtime/paired-folder-archive'
import {
  FOLDER_ARCHIVE_REVIEW_CHANGED,
  FOLDER_ARCHIVE_REVIEW_VERSION,
  FOLDER_ARCHIVE_UNSUPPORTED,
  type FolderArchiveTarget
} from '../../../../../../shared/rpc-contract/folder-archive-review'

export function createRemoveWorktree(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet
): WorktreeSlice['removeWorktree'] {
  return async (removalTarget, force, options) => {
    const worktreeId = removalTarget.id
    const policy = resolveWorktreeRemovalPreference(get().settings, force, options)
    // Why (STA-4343): this is the ONE chokepoint every delete entry point shares,
    // so host qualification is enforced here rather than at any single caller — a
    // guard bolted onto the sidebar would drift from the cleanup dialog's. The
    // caller confirmed ONE host's row; route at that host instead of the active
    // workspace's, which owns the same id elsewhere.
    const requiredExecutionHostId = removalTarget.executionHostId
    const start = beginHostQualifiedRemoval(
      get,
      worktreeId,
      requiredExecutionHostId,
      policy.forgetLocalOnly,
      options?.ignoreWorkspaceCleanupScanSurvivors === true
    )
    if (!start.ok) {
      return { ok: false, error: start.error }
    }
    const {
      removalRoute,
      hostId,
      removalGenerationGuard,
      sameIdSurvivingHostId: catalogSameIdSurvivingHostId
    } = start
    const sameIdSurvivingHostId =
      catalogSameIdSurvivingHostId ?? options?.sameIdSurvivingHostId ?? null
    const deleteStateKey = getWorktreeDeleteStateKey(get(), worktreeId, requiredExecutionHostId)
    set((s) => ({
      deleteStateByWorktreeId: {
        ...s.deleteStateByWorktreeId,
        [deleteStateKey]: {
          isDeleting: true,
          phase: 'deleting',
          ...(requiredExecutionHostId ? { executionHostId: requiredExecutionHostId } : {}),
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    }))

    try {
      const repoId = getRepoIdFromWorktreeId(worktreeId)
      const state = get()
      const repo = hostId ? findRepoOnHost(state.repos, repoId, hostId) : null
      const sharedFolder = Boolean(repo && isFolderRepo(repo))
      const target = runtimeTargetForOwnerEnvironment(removalRoute?.runtimeEnvironmentId ?? null)
      let approvedFolderArchiveHash: string | undefined
      let folderArchiveTarget: FolderArchiveTarget | undefined
      let folderArchiveOwnerPin: FolderArchiveOwnerPin | undefined
      if (!policy.forgetLocalOnly && repo && sharedFolder) {
        const reviewedPath = repo.path
        const reviewedAt = repo.addedAt
        if (target.kind === 'environment') {
          folderArchiveOwnerPin = await pinFolderArchiveOwner(target)
          const { archiveReview } = await callRuntimeRpc<{
            archiveReview?: {
              kind?: string
              script?: string | null
              cwd?: string
              returnsRemovalReceipt?: boolean
              folderArchiveReviewVersion?: number
              registeredAt?: number
            }
          }>(
            target,
            'repo.hooks',
            { repo: `id:${repoId}` },
            { ...folderArchiveOwnerPin, timeoutMs: 15_000 }
          )
          if (archiveReview?.kind !== 'folder') {
            throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
          }
          const script = archiveReview.script?.trim()
          if (script) {
            approvedFolderArchiveHash = await confirmSharedFolderArchive(
              state,
              repo.displayName,
              script
            )
            if (
              approvedFolderArchiveHash &&
              (archiveReview.returnsRemovalReceipt !== true ||
                archiveReview.folderArchiveReviewVersion !== FOLDER_ARCHIVE_REVIEW_VERSION)
            ) {
              throw new Error(FOLDER_ARCHIVE_UNSUPPORTED)
            }
            if (
              approvedFolderArchiveHash &&
              (archiveReview.cwd !== reviewedPath || archiveReview.registeredAt !== reviewedAt)
            ) {
              throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
            }
          }
        } else {
          approvedFolderArchiveHash = await approveSharedFolderArchive(
            get,
            repoId,
            hostId,
            removalRoute?.runtimeEnvironmentId
          )
        }
        if (approvedFolderArchiveHash) {
          folderArchiveTarget = { folderPath: reviewedPath, registeredAt: reviewedAt }
        }
      }
      // Why: forget-local touches no remote, so there's no archive hook to run or trust prompt needed.
      const reviewArchive = (): void => {
        void ensureHooksConfirmed(
          get,
          repoId,
          'archive',
          hostId,
          removalRoute?.runtimeEnvironmentId,
          undefined,
          { reviewOnly: true }
        )
      }
      // Why `get`: same-repo local deletes start together, and one approval must cover the rest.
      let approvedArchiveHash = ''
      const skipArchive = policy.forgetLocalOnly
        ? true
        : sharedFolder
          ? !approvedFolderArchiveHash
          : (await ensureHooksConfirmed(
              get,
              repoId,
              'archive',
              hostId,
              removalRoute?.runtimeEnvironmentId,
              undefined,
              {
                onApprovedHash: (hash) => {
                  approvedArchiveHash = hash
                }
              }
            )) === 'skip'

      const worktreeBeforeRemoval = findWorktreeOnConfirmedHost(
        get,
        worktreeId,
        requiredExecutionHostId
      )
      const beforeRemoval = captureWorktreeStateBeforeRemoval(get(), worktreeId, hostId)
      if (!policy.forgetLocalOnly) {
        removalGenerationGuard?.assertCurrent()
      }
      // Why: forget-local clears Quirky's records via local IPC regardless of host — the remote is gone or unreachable.
      const unprovableRemoteRouting = policy.forgetLocalOnly
        ? null
        : refuseUnprovableRemoteHostRouting(get, worktreeId, target.kind)
      if (unprovableRemoteRouting) {
        throw new Error(unprovableRemoteRouting)
      }
      let removalResult: RemoveWorktreeResult
      let snapshotPruneHandledByLocalMain = policy.forgetLocalOnly || target.kind === 'local'
      try {
        removalResult = await dispatchWorktreeRemoval({
          worktreeId,
          hostId,
          force: policy.force,
          skipArchive,
          approvedArchiveHash: sharedFolder ? undefined : approvedArchiveHash,
          approvedFolderArchiveHash,
          folderArchiveTarget,
          folderArchiveOwnerPin,
          get,
          target,
          options: policy.options,
          assertCurrent: () => {
            removalGenerationGuard?.assertCurrent()
            if (folderArchiveTarget && hostId) {
              const current = findRepoOnHost(get().repos, repoId, hostId)
              if (
                !current ||
                !isFolderRepo(current) ||
                current.path !== folderArchiveTarget.folderPath ||
                current.addedAt !== folderArchiveTarget.registeredAt
              ) {
                throw new Error(FOLDER_ARCHIVE_REVIEW_CHANGED)
              }
            }
          }
        })
      } catch (error) {
        if (
          !policy.forgetLocalOnly &&
          !options?.workspaceCleanupReceipt &&
          !options?.sidebarRemovalReceipt &&
          !approvedFolderArchiveHash &&
          target.kind !== 'local' &&
          (isRuntimeRepoNotFoundError(error) || isRuntimeSelectorNotFoundError(error))
        ) {
          // Missing means stale mirror; ambiguous or changed ownership must fail closed.
          const currentResolution = requiredExecutionHostId
            ? resolveWorktreeOperationRouteResultForHost(get(), worktreeId, requiredExecutionHostId)
            : resolveWorktreeOperationRouteResult(get(), worktreeId)
          if (currentResolution.kind === 'ambiguous') {
            throw error
          }
          if (currentResolution.kind === 'resolved') {
            removalGenerationGuard?.assertCurrent()
          }
          try {
            removalResult = await window.api.worktrees.forgetLocal({
              worktreeId,
              hostId,
              ...(options?.snapshotPruneBatchId
                ? { snapshotPruneBatchId: options.snapshotPruneBatchId }
                : {})
            })
            snapshotPruneHandledByLocalMain = true
          } catch (fallbackError) {
            // Preserve the remote verdict as fallback failure context.
            throw new Error(
              fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
              { cause: error }
            )
          }
        } else {
          throw error
        }
      }

      if (!snapshotPruneHandledByLocalMain) {
        await recordRemovedWorktreeSnapshotPrune({
          worktreeId,
          hostId,
          snapshotPruneBatchId: options?.snapshotPruneBatchId
        })
      }

      // Why (STA-4343): another host still owns this id, so the shared renderer
      // state (tabs, terminals, browsers) belongs to that live workspace — drop
      // only the confirmed host's row instead of tearing all of it down.
      //
      // The ephemeral VM is the exception — see completeSameIdHostScopedRemoval.
      if (requiredExecutionHostId) {
        const currentSameIdSurvivingHostId = resolveSameIdSurvivingHostId(
          get(),
          worktreeId,
          requiredExecutionHostId,
          options?.ignoreWorkspaceCleanupScanSurvivors === true
        )
        const confirmedSurvivingHostId = currentSameIdSurvivingHostId ?? sameIdSurvivingHostId
        if (confirmedSurvivingHostId) {
          const sameIdStillSurvives = prepareHostScopedRemovalCompletion(
            set,
            worktreeId,
            requiredExecutionHostId,
            confirmedSurvivingHostId,
            options?.ignoreWorkspaceCleanupScanSurvivors === true
          )
          if (sameIdStillSurvives) {
            warnIfArchiveHookDidNotRun(
              removalResult,
              policy.forgetLocalOnly,
              reviewArchive,
              Boolean(approvedFolderArchiveHash)
            )
            return completeSameIdHostScopedRemoval({
              set,
              get,
              worktreeId,
              requiredExecutionHostId,
              removalResult,
              removalRoute,
              target,
              worktreeBeforeRemoval,
              suppressPreservedBranchToast: options?.suppressPreservedBranchToast === true,
              rowAlreadyDropped: true
            })
          }
        }
      }

      // Why: invalidate stale probes once deletion is authoritative, so an old toast can't mutate a same-path replacement.
      forgetHugeRepoWarningDismissalsForWorktrees([worktreeId])
      forgetWorktreeSleepIntent(worktreeId)
      // Why: forget-local is legal while the host is unreachable, so record the removal here too — otherwise an
      // in-flight metadata read that snapshotted this row re-appends it, and disconnected polls never drop it.
      if (hostId && parseExecutionHostId(hostId)?.kind === 'ssh') {
        rememberAuthoritativelyRemovedWorktrees(hostId, [worktreeId])
      }

      const worktreeDisplayName = worktreeBeforeRemoval?.displayName?.trim()
      if (worktreeDisplayName && hostId) {
        try {
          await window.api.automations?.snapshotWorkspaceName?.({
            workspaceId: worktreeId,
            hostId,
            displayName: worktreeDisplayName
          })
        } catch (error) {
          // Why: snapshotting automation labels is best-effort; a stale preload/test harness must not block removal.
          console.warn('Failed to snapshot automation workspace name:', error)
        }
      }

      await tearDownRemovedWorktreeRendererState({
        set,
        get,
        worktreeId,
        hostId,
        requiredExecutionHostId,
        beforeRemoval,
        catalogVersion: removalResult?.catalogVersion
      })
      // Why: Source Control may be unmounted during deletion, so it can't be the only stale-draft cleanup path.
      clearSessionCommitDraftForWorktree(worktreeId)
      const preservedBranch = removalResult?.preservedBranch
      const cleanup = preservedBranch
        ? {
            worktreeId,
            branchName: preservedBranch.branchName,
            expectedHead: preservedBranch.head,
            ...(hostId ? { hostId } : {}),
            ...(removalRoute?.runtimeEnvironmentId
              ? { runtimeEnvironmentId: removalRoute.runtimeEnvironmentId }
              : {})
          }
        : null
      if (preservedBranch) {
        preservedBranchRuntimeTargetByCleanupKey.set(preservedBranchCleanupKey(cleanup!), {
          cleanup: cleanup!,
          target
        })
      }
      const branchCleanupOptions = {
        ...(hostId ? { hostId } : {}),
        ...(removalRoute?.runtimeEnvironmentId
          ? { runtimeEnvironmentId: removalRoute.runtimeEnvironmentId }
          : {})
      }
      const autoDeletedBranch = await completePreservedBranchCleanup({
        get,
        worktreeId,
        removalResult,
        worktreeBeforeRemoval,
        branchCleanupOptions,
        suppressToast: options?.suppressPreservedBranchToast === true
      })
      pruneHostedReviewLinkMutationGenerations([worktreeId])
      warnIfArchiveHookDidNotRun(
        removalResult,
        policy.forgetLocalOnly,
        reviewArchive,
        Boolean(approvedFolderArchiveHash)
      )
      return preservedBranch && cleanup && !autoDeletedBranch
        ? {
            ok: true as const,
            preservedBranch: {
              ...preservedBranch,
              ...(cleanup.hostId ? { hostId: cleanup.hostId } : {}),
              ...(cleanup.runtimeEnvironmentId
                ? { runtimeEnvironmentId: cleanup.runtimeEnvironmentId }
                : {})
            }
          }
        : { ok: true as const }
    } catch (err) {
      // Why: git refusing a non-force delete for dirty/untracked files is a handled user decision, not an app error.
      console.warn('Failed to remove worktree:', err)
      // The raw message arrives wrapped in Electron's IPC channel and class names; this string is
      // read by a user in a toast, and the refusal sentence has to lead it.
      const error = readIpcErrorDetail(err) ?? (err instanceof Error ? err.message : String(err))
      const forceDeleteReason = classifyWorktreeForceDeleteReason(
        error,
        policy.force,
        policy.options?.allowUnverifiedPtyStop === true
      )
      const locked = isLockedWorktreeRemovalError(error)
      // Why (#19334): the refusal is the only failure a retry can clear by waiving rather than by
      // fixing state, so the toast needs to know it may offer that choice.
      const canWaiveArchiveHook = isArchiveHookRemovalError(error)
      set((s) => ({
        deleteStateByWorktreeId: {
          ...s.deleteStateByWorktreeId,
          [deleteStateKey]: {
            isDeleting: false,
            ...(requiredExecutionHostId ? { executionHostId: requiredExecutionHostId } : {}),
            error,
            canForceDelete: forceDeleteReason !== null,
            forceDeleteReason,
            ...(canWaiveArchiveHook ? { canWaiveArchiveHook: true } : {}),
            ...(locked ? { lockReason: getLockedWorktreeRemovalReason(error) } : {})
          }
        }
      }))
      return { ok: false as const, error }
    }
  }
}
