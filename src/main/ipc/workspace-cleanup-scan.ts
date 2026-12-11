import type { Store } from '../persistence'
import { isFolderRepo } from '../../shared/repo-kind'
import { getRepoExecutionHostId, LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host'
import { readWorktreeMetaForHost } from '../persistence/host-qualified-worktree-meta'
import type { Repo } from '../../shared/repo-types'
import type { PRInfo } from '../../shared/github/pull-request-types'
import type { PRCacheView } from '../../shared/sidebar-list/workspace-review-facts'
import type { GitWorktreeInfo, Worktree } from '../../shared/worktree/types'
import { mergeWorktree } from './worktree-metadata-merge'
import type {
  WorkspaceCleanupAutomationRunLookup,
  WorkspaceCleanupCandidate,
  WorkspaceCleanupScanArgs,
  WorkspaceCleanupScanError,
  WorkspaceCleanupScanResult
} from '../../shared/workspace-cleanup'
import {
  handleRepoWorktreeListError,
  listCleanupGitWorktrees
} from './workspace-cleanup-worktree-listing'
import {
  resolveWorkspaceCleanupRepoGitRoute,
  type WorkspaceCleanupGitRoute
} from './workspace-cleanup-git-route'
import { shouldScanBroadWorkspaceCleanupWorktree } from './workspace-cleanup-scan-eligibility'
import {
  resolvePersistedWorkspaceCleanupActivityWorktree,
  resolveWorkspaceCleanupActivityWorktree,
  type WorkspaceCleanupFsActivityCache
} from './workspace-cleanup-activity'
import {
  buildWorkspaceCleanupCandidate,
  buildWorkspaceCleanupCandidateFromError,
  createWorkspaceCleanupAutomationRunLookup,
  isWorkspaceInactiveForCleanup
} from './workspace-cleanup-candidate'
import { synthesizeDisconnectedSshCleanupCandidates } from './workspace-cleanup-disconnected-ssh'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  appendWorkspaceCleanupItems,
  mapWorkspaceCleanupWithConcurrency,
  throwIfWorkspaceCleanupScanAborted,
  withWorkspaceCleanupTimeout
} from './workspace-cleanup-scan-primitives'
import { listWorkspaceCleanupFolderWorkspaces } from './workspace-cleanup-folder-workspaces'
import {
  createWorkspaceCleanupProgressEmitter,
  type WorkspaceCleanupScanOptions
} from './workspace-cleanup-progress-emitter'
import {
  getTargetWorktreeIdsByRepo,
  hasTargetedWorkspaceCleanupScan
} from './workspace-cleanup-scan-targets'
import { isWorktreeMetaOwnedByRepo } from '../worktree-metadata-ownership'
import { createWorkspaceCleanupRepoRefs } from './workspace-cleanup-merge-evidence'
import {
  createWorkspaceCleanupReleasedWorkerLookup,
  type WorkspaceCleanupReleasedWorkerLookup
} from './workspace-cleanup-orchestration-workers'

const WORKTREE_SCAN_CONCURRENCY = 3
// Why: SSH repos pay a worktree-list round trip each; strictly serial repos
// made scan wall-clock the sum of per-repo network latencies.
const REPO_SCAN_CONCURRENCY = 2

type WorkspaceCleanupScanRepoProgress = {
  onWorktreesDiscovered?: (count: number) => void
  onCandidateScanned?: (candidate: WorkspaceCleanupCandidate) => void
  onErrors?: (errors: WorkspaceCleanupScanError[]) => void
}

export async function scanWorkspaceCleanup(
  store: Store,
  args: WorkspaceCleanupScanArgs = {},
  options: WorkspaceCleanupScanOptions = {}
): Promise<WorkspaceCleanupScanResult> {
  throwIfWorkspaceCleanupScanAborted(options.signal)
  const scannedAt = Date.now()
  const targetWorktreeIdsByRepo = getTargetWorktreeIdsByRepo(args)
  if (hasTargetedWorkspaceCleanupScan(args) && targetWorktreeIdsByRepo.size === 0) {
    return { scannedAt, candidates: [], errors: [] }
  }
  const allRepos = store.getRepos()
  const repos =
    targetWorktreeIdsByRepo.size > 0
      ? allRepos.filter((repo) => targetWorktreeIdsByRepo.has(repo.id))
      : allRepos
  const repoOwnerCountById = new Map<string, number>()
  for (const repo of allRepos) {
    repoOwnerCountById.set(repo.id, (repoOwnerCountById.get(repo.id) ?? 0) + 1)
  }
  // One snapshot per scan: merged-review evidence reads it without the network.
  const prCache = store.getGitHubCache().pr
  const findAutomationRun =
    options.findAutomationRun ?? createWorkspaceCleanupAutomationRunLookup(store)
  const findReleasedWorker = createWorkspaceCleanupReleasedWorkerLookup(
    store,
    options.getOrchestrationDb
  )
  const progress = createWorkspaceCleanupProgressEmitter(args.scanId, scannedAt, options)
  const errors: WorkspaceCleanupScanResult['errors'] = []
  const candidates: WorkspaceCleanupCandidate[] = []

  try {
    const repoResults = await mapWorkspaceCleanupWithConcurrency(
      repos,
      REPO_SCAN_CONCURRENCY,
      async (repo) => {
        throwIfWorkspaceCleanupScanAborted(options.signal)
        const known = options.knownLocalWorktrees?.get(repo.id)
        if (
          options.knownLocalWorktrees &&
          (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID ||
            known?.repoPath !== repo.path ||
            known.repoAddedAt !== repo.addedAt)
        ) {
          return { scannedAt, candidates: [], errors: [] }
        }
        return scanRepoWorkspaces({
          store,
          repo,
          repoOwnerCount: repoOwnerCountById.get(repo.id) ?? 1,
          scannedAt,
          prCache,
          findAutomationRun,
          findReleasedWorker,
          targetWorktreeIds: targetWorktreeIdsByRepo.get(repo.id),
          refreshTargetActivity: args.worktreeId !== undefined || args.refreshActivity === true,
          includeAllWorkspaces: args.includeAllWorkspaces === true,
          skipGitWorktreeIds: new Set(args.skipGitWorktreeIds ?? []),
          checkPrunableRegistrations: options.checkPrunableRegistrations === true,
          onGitCheck: options.onGitCheck,
          knownLocalWorktrees: known?.rows,
          signal: options.signal,
          onWorktreesDiscovered: progress.addDiscovered,
          onCandidateScanned: progress.addCandidate,
          onErrors: progress.addErrors
        })
      }
    )
    for (const result of repoResults) {
      appendWorkspaceCleanupItems(candidates, result.candidates)
      appendWorkspaceCleanupItems(errors, result.errors)
    }
    return { scannedAt, candidates, errors }
  } finally {
    progress.flush()
  }
}

async function scanRepoWorkspaces(
  args: {
    store: Store
    repo: Repo
    repoOwnerCount: number
    scannedAt: number
    prCache: PRCacheView<PRInfo>
    findAutomationRun: WorkspaceCleanupAutomationRunLookup
    findReleasedWorker: WorkspaceCleanupReleasedWorkerLookup
    targetWorktreeIds?: ReadonlySet<string>
    refreshTargetActivity: boolean
    includeAllWorkspaces: boolean
    skipGitWorktreeIds: Set<string>
    checkPrunableRegistrations: boolean
    onGitCheck?: () => void
    knownLocalWorktrees?: Worktree[]
    signal?: AbortSignal
  } & WorkspaceCleanupScanRepoProgress
): Promise<WorkspaceCleanupScanResult> {
  const {
    store,
    repo,
    repoOwnerCount,
    scannedAt,
    prCache,
    findAutomationRun,
    findReleasedWorker,
    targetWorktreeIds,
    refreshTargetActivity,
    includeAllWorkspaces,
    skipGitWorktreeIds,
    signal,
    onWorktreesDiscovered,
    onCandidateScanned,
    onErrors
  } = args
  const errors: WorkspaceCleanupScanResult['errors'] = []
  const repoIsFolder = isFolderRepo(repo)
  let route: WorkspaceCleanupGitRoute
  let gitWorktrees: GitWorktreeInfo[] = []

  try {
    if (args.knownLocalWorktrees) {
      route = resolveWorkspaceCleanupRepoGitRoute(repo)
    } else {
      const discovered = await listCleanupGitWorktrees(store, repo, repoIsFolder, signal)
      route = discovered.route
      gitWorktrees = discovered.gitWorktrees
    }
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return handleRepoWorktreeListError({
      repo,
      targeted: targetWorktreeIds !== undefined,
      scannedAt,
      error,
      onErrors
    })
  }

  if (route.kind === 'ssh') {
    // Why: a disconnected host still owns real workspaces; the full list shows
    // them (blocked), while legacy scans keep omitting what they cannot inspect.
    const candidates =
      targetWorktreeIds || includeAllWorkspaces
        ? synthesizeDisconnectedSshCleanupCandidates(
            store,
            repo,
            scannedAt,
            repoOwnerCount,
            targetWorktreeIds,
            includeAllWorkspaces
          )
        : []
    onWorktreesDiscovered?.(candidates.length)
    for (const candidate of candidates) {
      onCandidateScanned?.(candidate)
    }
    return { scannedAt, candidates, errors: [] }
  }

  const mergedWorktrees =
    args.knownLocalWorktrees ??
    (repoIsFolder && includeAllWorkspaces
      ? listWorkspaceCleanupFolderWorkspaces(store, repo, repoOwnerCount)
      : gitWorktrees.map((gitWorktree) => {
          const worktreeId = `${repo.id}::${gitWorktree.path}`
          // Host-qualified first: the same repoId::path is a different checkout on each host.
          const hostMeta = readWorktreeMetaForHost(store, worktreeId, route.hostId)
          const meta = store.getWorktreeMeta(worktreeId)
          const ownedMeta =
            hostMeta ?? (isWorktreeMetaOwnedByRepo(repo, meta, repoOwnerCount) ? meta : undefined)
          return mergeWorktree(repo.id, gitWorktree, ownedMeta, repo.displayName)
        }))
  // Why: with includeAllWorkspaces the browser shows every workspace and lets
  // filters narrow it; an age threshold here would hide rows from all views.
  let targetedRows: Worktree[] | undefined
  if (targetWorktreeIds && args.knownLocalWorktrees) {
    const exactRows = new Map<string, Worktree | null>()
    for (const row of mergedWorktrees) {
      if (targetWorktreeIds.has(row.id)) {
        exactRows.set(row.id, exactRows.has(row.id) ? null : row)
      }
    }
    targetedRows = [...exactRows.values()].filter((row) => row !== null)
  }
  const candidateWorktrees =
    targetedRows ??
    (targetWorktreeIds
      ? mergedWorktrees.filter((worktree) => targetWorktreeIds.has(worktree.id))
      : mergedWorktrees.filter((worktree) =>
          shouldScanBroadWorkspaceCleanupWorktree({
            includeAllWorkspaces,
            repoIsFolder,
            worktree,
            scannedAt
          })
        ))
  // Why: with a target list or the full-list browser, every filtered row will
  // be reported; counting them upfront keeps the progress bar honest instead
  // of advancing discovered/scanned in lockstep at ~100%.
  const reportDiscoveredUpfront = targetWorktreeIds !== undefined || includeAllWorkspaces
  if (reportDiscoveredUpfront && candidateWorktrees.length > 0) {
    onWorktreesDiscovered?.(candidateWorktrees.length)
  }
  // Why: fs stat has no cancellation, so on a hung network/WSL mount every
  // timed-out row would abandon more threadpool work. After the first timeout,
  // stop statting this repo and use persisted activity only.
  let activityStatsUnavailable = false
  const fsActivityCache: WorkspaceCleanupFsActivityCache = new Map()
  const repoRefs = createWorkspaceCleanupRepoRefs(repo, signal)
  const candidatesWithSkipped = await mapWorkspaceCleanupWithConcurrency(
    candidateWorktrees,
    WORKTREE_SCAN_CONCURRENCY,
    async (worktree) => {
      throwIfWorkspaceCleanupScanAborted(signal)
      // Why: externally-created worktrees can miss Quirky activity stamps; local
      // filesystem metadata is a conservative guard before suggesting deletion.
      const persistedActivityWorktree = resolvePersistedWorkspaceCleanupActivityWorktree(worktree)
      const persistedActivityIsRecent = !isWorkspaceInactiveForCleanup(
        persistedActivityWorktree,
        scannedAt
      )
      const worktreeWithActivity =
        activityStatsUnavailable ||
        (targetWorktreeIds ? !refreshTargetActivity : persistedActivityIsRecent)
          ? persistedActivityWorktree
          : await resolveCleanupActivityWithTimeout(
              route,
              worktree,
              () => {
                activityStatsUnavailable = true
              },
              signal,
              fsActivityCache
            )
      const isInactive = isWorkspaceInactiveForCleanup(worktreeWithActivity, scannedAt)
      if (!targetWorktreeIds && !includeAllWorkspaces && !isInactive) {
        return null
      }
      if (!reportDiscoveredUpfront) {
        onWorktreesDiscovered?.(1)
      }
      const candidate = await buildWorkspaceCleanupCandidate({
        repo,
        worktree: worktreeWithActivity,
        scannedAt,
        route,
        prCache,
        // Why: full-fleet scans defer git for recently active rows; removal preflight
        // forces a fresh read before any selected row can be deleted.
        skipGit: skipGitWorktreeIds.has(worktreeWithActivity.id) || !isInactive,
        forceGitCheck: Boolean(targetWorktreeIds),
        checkPrunableRegistrations: args.checkPrunableRegistrations,
        onGitCheck: args.onGitCheck,
        findAutomationRun,
        releasedWorker: await findReleasedWorker(worktreeWithActivity, mergedWorktrees),
        repoRefs,
        signal
      }).catch((error) => {
        if (error instanceof WorkspaceCleanupScanCancelledError) {
          throw error
        }
        console.error('Workspace cleanup candidate scan failed', error)
        return buildWorkspaceCleanupCandidateFromError(repo, worktreeWithActivity, scannedAt)
      })
      onCandidateScanned?.(candidate)
      return candidate
    }
  )
  const candidates = candidatesWithSkipped.filter(
    (candidate): candidate is WorkspaceCleanupCandidate => candidate !== null
  )

  return { scannedAt, candidates, errors }
}

async function resolveCleanupActivityWithTimeout(
  route: WorkspaceCleanupGitRoute,
  worktree: Worktree,
  onActivityStatsUnavailable: () => void,
  signal?: AbortSignal,
  fsActivityCache?: WorkspaceCleanupFsActivityCache
): Promise<Worktree> {
  try {
    return await withWorkspaceCleanupTimeout(
      () =>
        resolveWorkspaceCleanupActivityWorktree(
          route,
          worktree,
          undefined,
          undefined,
          fsActivityCache
        ),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out reading worktree activity.',
      signal
    )
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    onActivityStatsUnavailable()
    console.warn('Workspace cleanup activity scan failed', error)
    return resolvePersistedWorkspaceCleanupActivityWorktree(worktree)
  }
}
