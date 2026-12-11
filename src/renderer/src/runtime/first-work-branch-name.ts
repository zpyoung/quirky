import type { ExecutionHostId } from '../../../shared/execution-host'
import type {
  FirstWorkBranchNameAction,
  FirstWorkBranchNameResult
} from '../../../shared/branch-name-from-work'
import { ipcOrRuntimeTargetForHostId } from './runtime-client-target'
import { callRuntimeRpc } from './runtime-rpc-client'

export async function requestFirstWorkBranchName(
  worktreeId: string,
  branch: string,
  host: ExecutionHostId | undefined,
  action: FirstWorkBranchNameAction
): Promise<FirstWorkBranchNameResult> {
  if (!host || host.startsWith('ssh:')) {
    return { available: false, renamed: false }
  }
  const target = ipcOrRuntimeTargetForHostId(host)
  if (!target) {
    return { available: false, renamed: false }
  }
  return callRuntimeRpc<FirstWorkBranchNameResult>(
    target,
    'worktree.firstWorkBranchName',
    {
      worktree: `id:${worktreeId}`,
      branch,
      action
    },
    { timeoutMs: action === 'available' ? 10_000 : 90_000 }
  )
}
