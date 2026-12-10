import type { RuntimeWorktreeRemoveResult } from '../../shared/runtime-types'
import { worktreeRemovalReplyTimeoutMs } from '../../shared/worktree/archive-hook-removal-gate'
import { RuntimeClientError, type RuntimeClient, type RuntimeRpcSuccess } from '../runtime-client'

export type WorktreeRemovalRequest = {
  worktree: string
  hostId: string
  force: boolean
  runHooks: boolean
  allowFailedArchiveHook: boolean
}

export async function requestWorktreeRemoval(
  client: RuntimeClient,
  request: WorktreeRemovalRequest
): Promise<RuntimeRpcSuccess<RuntimeWorktreeRemoveResult>> {
  try {
    return await client.call<RuntimeWorktreeRemoveResult>(
      'worktree.rm',
      {
        ...request,
        allowUnverifiedPtyStop: request.force,
        waitForBackgroundRemoval: true
      },
      { timeoutMs: worktreeRemovalReplyTimeoutMs(request.runHooks) }
    )
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'runtime_timeout') {
      throw new RuntimeClientError(
        'worktree_removal_in_progress',
        `Stopped waiting, but Quirky may still be deleting the checkout. Check \`quirky worktree show --worktree ${request.worktree}\` before retrying.`
      )
    }
    throw error
  }
}
