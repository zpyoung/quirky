import type { GitHistoryOptions, GitHistoryResult } from '../../../shared/git-history'
import type {
  GitConflictOperation,
  GitStagingArea,
  GitStatusResult
} from '../../../shared/git-status-types'
import { GIT_CHECK_IGNORED_MAX_PATHS } from '../../../shared/git-check-ignored-limit'
import {
  callRuntimeGit,
  resolveLocalWorktreePath,
  type RuntimeGitContext
} from './runtime-git-client-context'

const TIMEOUT = { timeoutMs: 15_000 }

export function getRuntimeGitStatus(
  context: RuntimeGitContext,
  options?: {
    admissionTier?: 'interactive' | 'status' | 'background'
    includeIgnored?: boolean
    includeLineStats?: boolean
    bypassEffectiveUpstreamNegativeCache?: boolean
    reuseLineStats?: boolean
    branchLineTotalMergeBase?: string
    signal?: AbortSignal
  }
): Promise<GitStatusResult> {
  return callRuntimeGit(
    context,
    'git.status',
    {
      ...(options?.admissionTier ? { admissionTier: options.admissionTier } : {}),
      ...(options?.includeIgnored ? { includeIgnored: true } : {}),
      ...(options?.includeLineStats === false ? { includeLineStats: false } : {}),
      ...(options?.bypassEffectiveUpstreamNegativeCache
        ? { bypassEffectiveUpstreamNegativeCache: true }
        : {}),
      ...(options?.reuseLineStats ? { reuseLineStats: true } : {}),
      ...(options?.branchLineTotalMergeBase
        ? { branchLineTotalMergeBase: options.branchLineTotalMergeBase }
        : {})
    },
    {
      ...TIMEOUT,
      // Why: idle safety refreshes of a paired host stay pooled; activity refreshes need cancellation.
      ...(options?.reuseLineStats && context.target.kind === 'environment'
        ? {}
        : { signal: options?.signal })
    }
  )
}

export async function setRuntimeGitStatusUpstreamRefWatch(
  context: RuntimeGitContext,
  args: { executionHostId: string; branch?: string; upstreamName?: string }
): Promise<void> {
  const target = context.target
  if (target.kind !== 'local' || !context.worktreeId) {
    return
  }
  await window.api.git.setStatusUpstreamRefWatch({
    worktreeId: context.worktreeId,
    worktreePath: resolveLocalWorktreePath(context),
    executionHostId: args.executionHostId,
    ...(context.connectionId ? { connectionId: context.connectionId } : {}),
    ...(args.branch ? { branch: args.branch } : {}),
    ...(args.upstreamName ? { upstreamName: args.upstreamName } : {})
  })
}

export function getRuntimeGitSubmoduleStatus(
  context: RuntimeGitContext,
  submodulePath: string,
  area: GitStagingArea = 'unstaged'
): Promise<GitStatusResult> {
  return callRuntimeGit(context, 'git.submoduleStatus', { submodulePath, area }, TIMEOUT)
}

export async function getRuntimeGitIgnoredPaths(
  context: RuntimeGitContext,
  paths: string[]
): Promise<string[]> {
  const ignored: string[] = []
  for (let start = 0; start < paths.length; start += GIT_CHECK_IGNORED_MAX_PATHS) {
    const chunk = paths.slice(start, start + GIT_CHECK_IGNORED_MAX_PATHS)
    ignored.push(
      ...(await callRuntimeGit<string[]>(context, 'git.checkIgnored', { paths: chunk }, TIMEOUT))
    )
  }
  return ignored
}

export function getRuntimeGitHistory(
  context: RuntimeGitContext,
  options: GitHistoryOptions = {}
): Promise<GitHistoryResult> {
  return callRuntimeGit(context, 'git.history', { ...options }, TIMEOUT)
}

export function getRuntimeGitConflictOperation(
  context: RuntimeGitContext
): Promise<GitConflictOperation> {
  return callRuntimeGit(context, 'git.conflictOperation', {}, TIMEOUT)
}
