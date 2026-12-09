import {
  abortSignalReason,
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../shared/abort-signal-reason'
import { isWorktreeCreatePreparation } from '../../shared/worktree/create-preparation'
import type { GitWorktreeInfo } from '../../shared/worktree/types'
import { annotateSparseCheckoutStatus, isTrueEmptyWorktreeListing } from './worktree-listing'
import { readTranslatedWorktreeGraph } from './worktree-list-reader'
import { canonicalWorktreePath } from './worktree-path-comparison'
import type { GitWorktreeExecOptions } from './worktree-operation-options'
import { WORKTREE_LIST_TIMEOUT_MS } from './worktree-operation-options'
import { resolveGitAdmissionTier } from './command-runner/git-operation-executor'
import { assertRegisteredWorktreeCatalogRoot } from './registered-worktree-catalog'

// Why: share concurrent raw `git worktree list --porcelain` scans across every scan kind and every
// caller's AbortSignal.
const inFlightRawWorktreeGraphs = new Map<string, Promise<GitWorktreeInfo[]>>()

// Why: mutation generations prevent listings from joining stale scans.
const worktreeScanGenerations = new Map<string, number>()

function hasInFlightWorktreeScanForRepo(canonicalRepoPath: string): boolean {
  const keyPrefix = `${canonicalRepoPath}\0`
  for (const key of inFlightRawWorktreeGraphs.keys()) {
    if (key.startsWith(keyPrefix)) {
      return true
    }
  }
  return false
}

export function bumpWorktreeScanGeneration(repoPath: string): void {
  const canonicalRepo = canonicalWorktreePath(repoPath)
  // Why: generations only prevent joining a pre-mutation scan; with no active scan, keeping the repo path just leaks completed mutation keys.
  if (!hasInFlightWorktreeScanForRepo(canonicalRepo)) {
    return
  }
  worktreeScanGenerations.set(canonicalRepo, (worktreeScanGenerations.get(canonicalRepo) ?? 0) + 1)
}

function pruneWorktreeScanGeneration(canonicalRepo: string): void {
  // Why: keep ordinary scan settlement O(1); only repos invalidated during an active scan need the cross-generation check.
  if (!worktreeScanGenerations.has(canonicalRepo)) {
    return
  }
  if (!hasInFlightWorktreeScanForRepo(canonicalRepo)) {
    worktreeScanGenerations.delete(canonicalRepo)
  }
}

export function _getWorktreeScanCacheSizesForTests(): { inFlight: number; generations: number } {
  return {
    inFlight: inFlightRawWorktreeGraphs.size,
    generations: worktreeScanGenerations.size
  }
}

export function _resetWorktreeScanCacheForTests(): void {
  inFlightRawWorktreeGraphs.clear()
  worktreeScanGenerations.clear()
}

/**
 * Coalesce the underlying raw `git worktree list --porcelain` subprocess across lenient, strict,
 * graph and detected callers regardless of `includeCreatePreparations` or per-caller `AbortSignal`.
 * Callers with different timeout budgets or admission tiers stay in separate flights so a shorter
 * timeout never fails a longer-budget caller and interactive calls never wait behind background ones.
 */
function readSharedRawWorktreeGraph(
  repoPath: string,
  options: GitWorktreeExecOptions
): Promise<GitWorktreeInfo[]> {
  if (options.signal?.aborted) {
    return Promise.reject(abortSignalReason(options.signal))
  }
  const canonicalRepo = canonicalWorktreePath(repoPath)
  const generation = worktreeScanGenerations.get(canonicalRepo) ?? 0
  const admissionTier = resolveGitAdmissionTier(options.admissionTier)
  const effectiveTimeout = options.timeout ?? WORKTREE_LIST_TIMEOUT_MS
  // Why: strip per-caller signals so one caller aborting never cancels or splits the shared scan.
  // Rows are translated against the creator's repoPath spelling, so spellings stay separate; the
  // canonical prefix keeps generation fencing shared across them.
  const key = `${canonicalRepo}\0${repoPath}\0${options.wslDistro ?? ''}\0${generation}\0${admissionTier}\0${effectiveTimeout}`
  let scan = inFlightRawWorktreeGraphs.get(key)
  if (!scan) {
    const sharedOptions: GitWorktreeExecOptions = {
      ...(options.wslDistro !== undefined ? { wslDistro: options.wslDistro } : {}),
      ...(options.admissionTier !== undefined ? { admissionTier: options.admissionTier } : {}),
      timeout: effectiveTimeout
    }
    const created: Promise<GitWorktreeInfo[]> = readTranslatedWorktreeGraph(
      repoPath,
      sharedOptions
    ).finally(() => {
      if (inFlightRawWorktreeGraphs.get(key) === created) {
        inFlightRawWorktreeGraphs.delete(key)
      }
      pruneWorktreeScanGeneration(canonicalRepo)
    })
    inFlightRawWorktreeGraphs.set(key, created)
    scan = created
  }
  return options.signal ? waitForPromiseWithSignal(scan, options.signal) : scan
}

function filterVisibleWorktrees(
  worktrees: GitWorktreeInfo[],
  options: GitWorktreeExecOptions
): GitWorktreeInfo[] {
  return options.includeCreatePreparations
    ? worktrees
    : worktrees.filter((worktree) => !isWorktreeCreatePreparation(worktree))
}

/**
 * List all worktrees for a git repo at the given path. Concurrent calls for the same repo share
 * one Git scan, and one caller's AbortSignal only cancels that caller. Git failures soften to `[]`.
 */
export async function listWorktrees(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const worktrees = await listWorktreeGraph(repoPath, options)
  throwIfSignalAborted(options.signal)
  return annotateSparseCheckoutStatus(repoPath, worktrees, options)
}

/**
 * List the worktree graph without sparse-checkout probes. Concurrent callers share the same
 * generation-fenced scan; a Git failure softens to `[]`.
 */
export async function listWorktreeGraph(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  try {
    const worktrees = await readSharedRawWorktreeGraph(repoPath, options)
    return filterVisibleWorktrees(worktrees, options)
  } catch (err) {
    if (options.signal?.aborted) {
      throw err
    }
    if (await isTrueEmptyWorktreeListing(repoPath, err)) {
      return []
    }
    console.warn(`[git/worktree] listWorktreeGraph failed for ${repoPath}:`, err)
    return []
  }
}

/**
 * `listWorktreesStrict` through the same shared scan, so callers that must see a Git failure
 * (worktree-create verification) still coalesce with a concurrent refresh (#16520).
 */
export async function listWorktreesSharedStrict(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  const worktrees = await readSharedRawWorktreeGraph(repoPath, options)
  throwIfSignalAborted(options.signal)
  return annotateSparseCheckoutStatus(repoPath, filterVisibleWorktrees(worktrees, options), options)
}

/**
 * The detected scan's discipline: reject a Git/host failure so it cannot publish as an
 * authoritative empty listing, but still answer `[]` for a repo that is gone or not a repo.
 */
export async function listWorktreesSharedStrictAllowingTrueEmpty(
  repoPath: string,
  options: GitWorktreeExecOptions = {}
): Promise<GitWorktreeInfo[]> {
  try {
    const worktrees = filterVisibleWorktrees(
      await readSharedRawWorktreeGraph(repoPath, options),
      options
    )
    await assertRegisteredWorktreeCatalogRoot(repoPath, worktrees, options)
    return annotateSparseCheckoutStatus(repoPath, worktrees, options)
  } catch (err) {
    if (options.signal?.aborted) {
      throw err
    }
    if (await isTrueEmptyWorktreeListing(repoPath, err)) {
      return []
    }
    throw err
  }
}
