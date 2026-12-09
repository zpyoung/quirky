import type {
  GitPausedOperation,
  GitPausedOperationAction
} from '../../../../../../shared/git-paused-operation'
import type { RuntimeClientTarget } from '../../../../../../shared/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { RuntimeRpcCallError } from '@/runtime/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '@/runtime/runtime-worktree-selector'

export async function readPausedOperation(
  target: RuntimeClientTarget,
  worktreeId: string
): Promise<GitPausedOperation | null> {
  return callRuntimeRpc(target, 'git.pausedOperation', {
    worktree: toRuntimeWorktreeSelector(worktreeId)
  })
}

export async function updatePausedOperation(
  target: RuntimeClientTarget,
  worktreeId: string,
  request: GitPausedOperationAction
): Promise<void> {
  await callRuntimeRpc(
    target,
    'git.updatePausedOperation',
    { worktree: toRuntimeWorktreeSelector(worktreeId), ...request },
    { timeoutMs: 120_000 }
  )
}

export function pausedOperationErrorMessage(error: unknown): string {
  if (error instanceof RuntimeRpcCallError && error.code === 'method_not_found') {
    return 'This host does not support paused-operation controls yet. Use Git in the workspace terminal.'
  }
  return error instanceof Error ? error.message : String(error)
}
