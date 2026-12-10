import { MERGE_EXPECTED_HEAD_RUNTIME_CAPABILITY } from '../../../src/shared/source-control-runtime-capabilities'
import { normalizePRHeadSha } from '../../../src/shared/github/pull-request-head-sha'
import type { RpcOperationSender } from '../transport/rpc-operation-sender'
import { taskRuntimeStatusRead } from './mobile-task-runtime-operations'

export async function requireMobileGithubMergeHead(
  client: RpcOperationSender,
  observed: string | undefined
): Promise<string> {
  const head = normalizePRHeadSha(observed)
  if (!head) {
    throw new Error('Open the pull request details and load its head before merging.')
  }
  const status = taskRuntimeStatusRead.interpret(await taskRuntimeStatusRead.request(client))
  if (!status.capabilities?.includes(MERGE_EXPECTED_HEAD_RUNTIME_CAPABILITY)) {
    throw new Error('Update the workspace host to merge safely.')
  }
  return head
}
