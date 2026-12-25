import type { GitForkSyncExpectedUpstream, GitForkSyncResult } from '../../../shared/git-fork-sync'
import type { GitUpstreamStatus } from '../../../shared/git-status-types'
import { GIT_WRITE_RPC_TIMEOUT_MS } from '../../../shared/git-write-rpc-timeout'
import { REBASE_FROM_BASE_RPC_TIMEOUT_MS } from '../../../shared/git-rebase-source'
import type { GitPushTarget } from '../../../shared/worktree/types'
import { callRuntimeGit, type RuntimeGitContext } from './runtime-git-client-context'

const ABORT_TIMEOUT = { timeoutMs: 30_000 }
const WRITE_TIMEOUT = { timeoutMs: GIT_WRITE_RPC_TIMEOUT_MS }

export async function abortRuntimeGitMerge(context: RuntimeGitContext): Promise<void> {
  await callRuntimeGit(context, 'git.abortMerge', {}, ABORT_TIMEOUT)
}

export async function abortRuntimeGitRebase(context: RuntimeGitContext): Promise<void> {
  await callRuntimeGit(context, 'git.abortRebase', {}, ABORT_TIMEOUT)
}

export function getRuntimeGitUpstreamStatus(
  context: RuntimeGitContext,
  pushTarget?: GitPushTarget
): Promise<GitUpstreamStatus> {
  return callRuntimeGit(context, 'git.upstreamStatus', pushTarget ? { pushTarget } : {}, {
    timeoutMs: 15_000
  })
}

export async function fetchRuntimeGit(
  context: RuntimeGitContext,
  pushTarget?: GitPushTarget
): Promise<void> {
  await callRuntimeGit(context, 'git.fetch', pushTarget ? { pushTarget } : {}, WRITE_TIMEOUT)
}

export function syncRuntimeGitForkDefaultBranch(
  context: RuntimeGitContext,
  expectedUpstream: GitForkSyncExpectedUpstream
): Promise<GitForkSyncResult> {
  return callRuntimeGit(context, 'git.forkSync', { expectedUpstream }, { timeoutMs: 60_000 })
}

export async function pullRuntimeGit(
  context: RuntimeGitContext,
  pushTarget?: GitPushTarget
): Promise<void> {
  await callRuntimeGit(context, 'git.pull', pushTarget ? { pushTarget } : {}, WRITE_TIMEOUT)
}

export async function fastForwardRuntimeGit(
  context: RuntimeGitContext,
  pushTarget?: GitPushTarget
): Promise<void> {
  await callRuntimeGit(context, 'git.fastForward', pushTarget ? { pushTarget } : {}, WRITE_TIMEOUT)
}

export async function rebaseRuntimeGitFromBase(
  context: RuntimeGitContext,
  baseRef: string
): Promise<void> {
  await callRuntimeGit(
    context,
    'git.rebaseFromBase',
    { baseRef },
    { timeoutMs: REBASE_FROM_BASE_RPC_TIMEOUT_MS }
  )
}

export async function pushRuntimeGit(
  context: RuntimeGitContext,
  args: { publish?: boolean; pushTarget?: GitPushTarget; forceWithLease?: boolean } = {}
): Promise<void> {
  await callRuntimeGit(
    context,
    'git.push',
    {
      ...(args.publish !== undefined ? { publish: args.publish } : {}),
      ...(args.pushTarget !== undefined ? { pushTarget: args.pushTarget } : {}),
      ...(args.forceWithLease !== undefined ? { forceWithLease: args.forceWithLease } : {})
    },
    WRITE_TIMEOUT
  )
}

export function commitRuntimeGit(
  context: RuntimeGitContext,
  message: string
): Promise<{ success: boolean; error?: string }> {
  return callRuntimeGit(context, 'git.commit', { message }, WRITE_TIMEOUT)
}
