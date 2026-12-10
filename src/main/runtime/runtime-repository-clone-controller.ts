import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { DEFAULT_REPO_BADGE_COLOR } from '../../shared/constants'
import { LOCAL_EXECUTION_HOST_ID, type ExecutionHostId } from '../../shared/execution-host'
import type { Repo } from '../../shared/repo-types'
import { isFolderRepo } from '../../shared/repo-kind'
import { getGitCloneFailureMessage } from '../../shared/git-clone-failure-message'
import {
  cleanupClaimedCloneTarget,
  claimCloneTarget,
  deriveValidatedClonePath,
  getClonePathComparisonKey
} from '../git/repo-clone-path'
import {
  gitExecFileAsync,
  gitSpawnAfterWindowsEnvironmentReady,
  promptGuardGitEnv
} from '../git/runner'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'
import { reuseSavedCloneTarget } from '../git/saved-clone-target'
import { runWithGitReadCacheInvalidation } from '../git/status'
import { invalidateAuthorizedRootsCache } from '../ipc/registered-worktree-roots-cache'
import { detectRepoIconAndUpstream } from '../repo-icon-autodetect'
import { getRepoName } from '../git/repo'
import { prepareLocalWorktreeRootForRepo } from '../worktree-root-preparation'
import { resolveCreatePathAlias } from '../worktree-create-in-flight'
import type { RuntimeStore } from './runtime-store-contract'
import { runtimeRepoIsRegistrationCandidate } from './runtime-worktree-selection'
import { resolveClonedFolderConversion } from '../folder-repo-git-conversion'
import { findExtraFolderWorkspaceIds } from '../folder-workspace-meta-presence'

type RuntimeRepositoryCloneDependencies = {
  getStore: () => RuntimeStore | null
  invalidateResolvedWorktrees: () => void
  invalidateWorktreeScan: (repoId: string) => void
  notifyReposChanged: () => void
}

type CloneCancellation = { signal: AbortSignal; seal: () => void }

export class RuntimeRepositoryCloneController {
  private readonly inFlightByPath = new Map<string, Promise<void>>()

  constructor(private readonly deps: RuntimeRepositoryCloneDependencies) {}

  async clone(
    url: string,
    destination: string,
    executionHostId?: ExecutionHostId | null,
    cancellation?: CloneCancellation
  ): Promise<Repo> {
    if (!this.deps.getStore()) {
      throw new Error('runtime_unavailable')
    }
    const trimmedUrl = url.trim()
    const trimmedDestination = destination.trim()
    if (!trimmedDestination) {
      throw new Error('Clone destination is required')
    }
    const clonePath = deriveValidatedClonePath({ url: trimmedUrl, destination: trimmedDestination })
    const clonePathKey = getClonePathComparisonKey(clonePath)
    const previous = this.inFlightByPath.get(clonePathKey) ?? Promise.resolve()
    const { promise: current, resolve: release } = Promise.withResolvers<void>()
    const tail = previous.then(
      () => current,
      () => current
    )
    this.inFlightByPath.set(clonePathKey, tail)
    try {
      await waitForPromiseWithSignal(previous, cancellation?.signal)
      return await runWithGitReadCacheInvalidation(() =>
        this.cloneAfterPathLock(
          trimmedUrl,
          trimmedDestination,
          clonePath,
          clonePathKey,
          executionHostId,
          cancellation
        )
      )
    } finally {
      release()
      void tail.then(() => {
        if (this.inFlightByPath.get(clonePathKey) === tail) {
          this.inFlightByPath.delete(clonePathKey)
        }
      })
    }
  }

  private async cloneAfterPathLock(
    trimmedUrl: string,
    trimmedDestination: string,
    clonePath: string,
    clonePathKey: string,
    executionHostId?: ExecutionHostId | null,
    cancellation?: CloneCancellation
  ): Promise<Repo> {
    const store = this.deps.getStore()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const canonicalPath = await resolveCreatePathAlias(clonePath)
    const canonicalPathKey = getClonePathComparisonKey(canonicalPath)
    // Why: git runs in this process, so an SSH project at the same path string is another machine's.
    const findSaved = (): Repo | undefined =>
      store.getRepos().find((repo) => {
        return (
          (getClonePathComparisonKey(repo.path) === clonePathKey ||
            getClonePathComparisonKey(repo.path) === canonicalPathKey) &&
          runtimeRepoIsRegistrationCandidate(repo, executionHostId)
        )
      })
    const reused = await reuseSavedCloneTarget(findSaved, trimmedUrl, LOCAL_EXECUTION_HOST_ID)
    cancellation?.signal.throwIfAborted()
    if (reused) {
      cancellation?.seal()
      return reused
    }

    await mkdir(trimmedDestination, { recursive: true })
    cancellation?.signal.throwIfAborted()
    const claimedTarget = await claimCloneTarget(clonePath)
    if (cancellation) {
      if (!claimedTarget.canCleanup) {
        throw new Error('The clone folder already exists. Choose a different destination.')
      }
      try {
        await gitExecFileAsync(['clone', '--', trimmedUrl, clonePath], {
          cwd: trimmedDestination,
          admissionTier: 'interactive',
          env: promptGuardGitEnv(),
          signal: cancellation.signal,
          terminationBarrier: true
        })
        cancellation.signal.throwIfAborted()
      } catch (error) {
        await cleanupClaimedCloneTarget(clonePath, claimedTarget)
        cancellation.signal.throwIfAborted()
        const stderr =
          error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
            ? error.stderr
            : error instanceof Error
              ? error.message
              : String(error)
        throw new Error(`Clone failed: ${getGitCloneFailureMessage(stderr, { clonePath })}`)
      }
      cancellation.seal()
    } else {
      let proc: Awaited<ReturnType<typeof gitSpawnAfterWindowsEnvironmentReady>>
      try {
        proc = await gitSpawnAfterWindowsEnvironmentReady(
          ['clone', '--progress', '--', trimmedUrl, clonePath],
          {
            cwd: trimmedDestination,
            admissionTier: 'interactive',
            env: promptGuardGitEnv(),
            stdio: ['ignore', 'ignore', 'pipe']
          }
        )
      } catch (error) {
        await cleanupClaimedCloneTarget(clonePath, claimedTarget)
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(`Clone failed: ${message}`)
      }
      await new Promise<void>((resolve, reject) => {
        let stderrTail = ''
        let settled = false
        proc.stderr?.on('data', (chunk: Buffer) => {
          stderrTail = (stderrTail + chunk.toString()).slice(-4096)
        })
        const finish = async (
          code: number | null,
          signal: NodeJS.Signals | null,
          error?: Error
        ) => {
          if (settled) {
            return
          }
          settled = true
          if (error || code !== 0 || signal) {
            await cleanupClaimedCloneTarget(clonePath, claimedTarget)
          }
          if (error) {
            reject(new Error(`Clone failed: ${error.message}`))
          } else if (signal === 'SIGTERM') {
            reject(new Error('Clone aborted'))
          } else if (code === 0) {
            resolve()
          } else {
            reject(
              new Error(`Clone failed: ${getGitCloneFailureMessage(stderrTail, { clonePath })}`)
            )
          }
        }
        proc.on('error', (error) => void finish(null, null, error))
        proc.on('close', (code, signal) => void finish(code, signal))
      })
    }

    const existing = findSaved()
    if (existing) {
      const conversion = await resolveClonedFolderConversion(store, existing)
      const current = findSaved()
      if (
        current &&
        conversion &&
        findExtraFolderWorkspaceIds(current, store.getAllWorktreeMeta()).length === 0 &&
        current.path === existing.path &&
        isFolderRepo(current) &&
        runtimeRepoIsRegistrationCandidate(current, executionHostId)
      ) {
        const updated = store.updateRepo(current, { kind: 'git', ...conversion })
        if (updated) {
          await prepareLocalWorktreeRootForRepo(store, updated)
          invalidateAuthorizedRootsCache()
          this.invalidate(updated.id)
          return updated
        }
      }
      // Why: git re-created this project's folder, so its worktree root is gone with it and the
      // authorized-roots cache still holds the answers from before the folder came back.
      if (current) {
        await prepareLocalWorktreeRootForRepo(store, current)
        invalidateAuthorizedRootsCache()
        this.invalidate(current.id)
        return current
      }
    }
    // `cloneRepo` ran `git clone` in this process (see `assertCloneHostIsSupported`), so the
    // checkout is here regardless of the host id stamped on the row.
    const detected = await detectRepoIconAndUpstream({
      repoPath: canonicalPath,
      kind: 'git',
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })
    const repo: Repo = {
      id: randomUUID(),
      path: canonicalPath,
      displayName: getRepoName(clonePath),
      badgeColor: DEFAULT_REPO_BADGE_COLOR,
      ...(executionHostId != null ? { executionHostId } : {}),
      ...detected,
      addedAt: Date.now(),
      kind: 'git',
      externalWorktreeVisibilityLegacy: false
    }
    store.addRepo(repo)
    await prepareLocalWorktreeRootForRepo(store, repo)
    invalidateAuthorizedRootsCache()
    this.invalidate(repo.id)
    return store.getRepo(repo.id) ?? repo
  }

  private invalidate(repoId: string): void {
    this.deps.invalidateResolvedWorktrees()
    this.deps.invalidateWorktreeScan(repoId)
    this.deps.notifyReposChanged()
  }
}
