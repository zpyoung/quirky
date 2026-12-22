import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../../shared/protocol-version'
import type { RpcRequest } from '../../../core'

export function createFederationWorkerStartRequest(
  taskId: string,
  overrides: Record<string, unknown> = {}
): RpcRequest {
  return {
    id: 'rpc_worker_start',
    authToken: 'coordinator-token',
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION,
    orchestrationRequestId: 'request_linux_worker',
    method: 'orchestration.workerStart',
    params: {
      task: taskId,
      from: 'term_coord',
      on: 'linux',
      worktree: 'new-top-level',
      repo: 'id:linux-repo',
      name: 'linux-audit',
      agent: 'codex',
      ...overrides
    }
  }
}
