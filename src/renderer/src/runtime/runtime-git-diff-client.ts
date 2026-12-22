import type {
  GitBranchCompareResult,
  GitCommitCompareResult,
  GitDiffResult
} from '../../../shared/git-diff-compare-types'
import { callRuntimeGit, type RuntimeGitContext } from './runtime-git-client-context'

const TIMEOUT = { timeoutMs: 15_000 }

export function getRuntimeGitDiff(
  context: RuntimeGitContext,
  args: {
    filePath: string
    staged: boolean
    compareAgainstHead?: boolean
    oldPath?: string
    signal?: AbortSignal
    legacyTextPreview?: true
  }
): Promise<GitDiffResult> {
  const { signal, ...diffArgs } = args
  return callRuntimeGit(context, 'git.diff', diffArgs, { ...TIMEOUT, signal })
}

export function getRuntimeGitBranchCompare(
  context: RuntimeGitContext,
  baseRef: string,
  admissionTier: 'interactive' | 'background' = 'interactive'
): Promise<GitBranchCompareResult> {
  return callRuntimeGit(context, 'git.branchCompare', { baseRef, admissionTier }, TIMEOUT)
}

export function getRuntimeGitCommitCompare(
  context: RuntimeGitContext,
  commitId: string
): Promise<GitCommitCompareResult> {
  return callRuntimeGit(context, 'git.commitCompare', { commitId }, TIMEOUT)
}

export function getRuntimeGitBranchDiff(
  context: RuntimeGitContext,
  args: {
    compare: { baseRef: string; baseOid: string; headOid: string; mergeBase: string }
    filePath: string
    oldPath?: string
  }
): Promise<GitDiffResult> {
  return callRuntimeGit(context, 'git.branchDiff', args, TIMEOUT)
}

export function getRuntimeGitCommitDiff(
  context: RuntimeGitContext,
  args: {
    commitOid: string
    parentOid?: string | null
    filePath: string
    oldPath?: string
  }
): Promise<GitDiffResult> {
  return callRuntimeGit(context, 'git.commitDiff', args, TIMEOUT)
}
