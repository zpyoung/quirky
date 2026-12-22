import {
  requireGitStageWorktreeScopeReceipt,
  type GitStageWorktreeScope
} from '../../../shared/git-stage-worktree-scope'
import { callRuntimeGit, type RuntimeGitContext } from './runtime-git-client-context'

const TIMEOUT = { timeoutMs: 15_000 }

export async function stageRuntimeGitPath(
  context: RuntimeGitContext,
  filePath: string
): Promise<void> {
  await callRuntimeGit(context, 'git.stage', { filePath }, TIMEOUT)
}

export async function bulkStageRuntimeGitPaths(
  context: RuntimeGitContext,
  filePaths: string[]
): Promise<void> {
  await callRuntimeGit(context, 'git.bulkStage', { filePaths }, TIMEOUT)
}

/** Stage every change the host sees, for a capped listing that cannot name them all. */
export async function stageRuntimeGitWorktreeScope(
  context: RuntimeGitContext,
  scope: GitStageWorktreeScope
): Promise<void> {
  // Why no paths: an older host strips `scope` and stages `filePaths`, so an empty list makes that a no-op.
  const reply = await callRuntimeGit<unknown>(
    context,
    'git.bulkStage',
    { filePaths: [], scope },
    TIMEOUT
  )
  requireGitStageWorktreeScopeReceipt(reply, scope)
}

export async function unstageRuntimeGitPath(
  context: RuntimeGitContext,
  filePath: string
): Promise<void> {
  await callRuntimeGit(context, 'git.unstage', { filePath }, TIMEOUT)
}

export async function bulkUnstageRuntimeGitPaths(
  context: RuntimeGitContext,
  filePaths: string[]
): Promise<void> {
  await callRuntimeGit(context, 'git.bulkUnstage', { filePaths }, TIMEOUT)
}

export async function bulkDiscardRuntimeGitPaths(
  context: RuntimeGitContext,
  filePaths: string[]
): Promise<void> {
  await callRuntimeGit(context, 'git.bulkDiscard', { filePaths }, TIMEOUT)
}

export async function discardRuntimeGitPath(
  context: RuntimeGitContext,
  filePath: string
): Promise<void> {
  await callRuntimeGit(context, 'git.discard', { filePath }, TIMEOUT)
}

export function getRuntimeGitRemoteFileUrl(
  context: RuntimeGitContext,
  args: { relativePath: string; line: number; endLine?: number }
): Promise<string | null> {
  return callRuntimeGit(context, 'git.remoteFileUrl', args, TIMEOUT)
}

export function getRuntimeGitRemoteCommitUrl(
  context: RuntimeGitContext,
  args: { sha: string }
): Promise<string | null> {
  return callRuntimeGit(context, 'git.remoteCommitUrl', args, TIMEOUT)
}
