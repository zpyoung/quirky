import { getRepoExecutionHostId } from '../../../../../shared/execution-host'
import { getWorkstreamWorkerHooks } from '../../../orchestration/workstream-worker-hooks'
import type { RpcContext } from '../../core'
import {
  registerWorkstreamOwnedWorktree,
  type WorkstreamMembershipReceipt
} from '../orchestration/worker/worker-worktree-creation'
import { resolveWorkstreamCaller } from './workstream-rpc-caller'

/**
 * Makes a worktree a workstream orchestrator creates with `quirky worktree create` an owned member
 * of its workstream, as one from `worker-start` is. Any other caller gets undefined and no change.
 */
export async function registerOrchestratorCreatedWorktree(args: {
  context: Pick<
    RpcContext,
    'orchestrationCaller' | 'orchestrationCompatibilityEvidence' | 'runtime' | 'pairedDeviceId'
  >
  params: unknown
  repo: Parameters<typeof getRepoExecutionHostId>[0]
  worktree: { id: string; branch?: string | null }
}): Promise<WorkstreamMembershipReceipt | undefined> {
  const caller = await resolveWorkstreamCaller(args.context, 'worktree.create', args.params)
  if (!caller.agentSessionId) {
    return undefined
  }
  const workstream = getWorkstreamWorkerHooks().workstreamForOrchestratorSession(
    caller.agentSessionId
  )
  if (!workstream || workstream.role === 'liaison') {
    return undefined
  }
  return registerWorkstreamOwnedWorktree({
    workstreamId: workstream.workstreamId,
    hostId: getRepoExecutionHostId(args.repo),
    worktreeId: args.worktree.id,
    branch: args.worktree.branch ? args.worktree.branch.replace(/^refs\/heads\//, '') : null
  })
}
