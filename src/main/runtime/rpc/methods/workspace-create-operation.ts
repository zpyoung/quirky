import { canonicalAgentSessionDigest } from '../../../../shared/agent-session-mutation-envelope'
import type { WorkspaceCreateReceipt } from '../../../../shared/agent-session-operation-ledger'
import { parseAgentSessionOperationTimestamp } from '../../../../shared/agent-session-host-authority'
import type { RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import { rpcCallerOperationKey } from '../rpc-caller-identity'

type CreateMethod = keyof WorkspaceCreateReceipt
type ActiveCreate = { fingerprint: string; result: Promise<WorkspaceCreateReceipt> }
const activeByRuntime = new WeakMap<RpcContext['runtime'], Map<string, ActiveCreate>>()

function unavailable(reason: string) {
  return new PublicRpcError(
    'conflict',
    reason,
    [],
    {},
    'This host has no matching completed create receipt. Inspect the workspace list before creating anything again.'
  )
}

export async function runWorkspaceCreateOperation<M extends CreateMethod>(
  context: RpcContext,
  method: M,
  params: Record<string, unknown> & { operationId?: string },
  execute?: () => Promise<NonNullable<WorkspaceCreateReceipt[M]>>
): Promise<NonNullable<WorkspaceCreateReceipt[M]>> {
  if (!params.operationId) {
    if (execute) {
      return execute()
    }
    throw unavailable('workspace_create_operation_required')
  }
  const { operationId, ...payload } = params
  if (payload.clientMutationId !== undefined) {
    throw unavailable('workspace_create_operation_conflict')
  }
  const { caller, clientKind, pairedDeviceParentId, runtime } = context
  if (!caller || parseAgentSessionOperationTimestamp(operationId) === null) {
    throw unavailable('workspace_create_operation_invalid')
  }
  const callerKey = rpcCallerOperationKey(caller)
  const fingerprint = canonicalAgentSessionDigest({
    method,
    caller,
    clientKind,
    pairedDeviceParentId,
    source: context.orchestrationCompatibilityEvidence,
    payload
  })
  const read = (receipt: WorkspaceCreateReceipt | undefined) => {
    const result = receipt?.[method]
    if (
      !result ||
      typeof result !== 'object' ||
      !('worktree' in result
        ? typeof result.worktree?.id === 'string'
        : typeof result.folderWorkspace?.id === 'string')
    ) {
      throw unavailable('workspace_create_receipt_unavailable')
    }
    return result
  }
  let active = activeByRuntime.get(runtime)
  const prior = active?.get(operationId)
  if (prior) {
    if (prior.fingerprint !== fingerprint) {
      throw unavailable('workspace_create_operation_conflict')
    }
    let receipt: WorkspaceCreateReceipt
    try {
      receipt = await prior.result
    } catch {
      throw unavailable('workspace_create_receipt_unavailable')
    }
    return read(receipt)
  }
  const operation = { callerKey, operationId, fingerprint, now: Date.now() }
  const fromLedger = async () => {
    const store = await runtime.openAgentSessionRecordStore()
    const admission = execute
      ? await store.admitAndClaimOperation(
          { ...operation, operationIdScope: 'global' },
          (decision) => decision.decision === 'admit'
        )
      : undefined
    if (execute && admission?.claim?.claim === 'won') {
      const receipt: WorkspaceCreateReceipt = { [method]: await execute() }
      try {
        await store.recordOperationOutcome({
          callerKey,
          operationId,
          outcome: { status: 'succeeded', sessionId: '', workspaceCreate: receipt }
        })
      } catch (cause) {
        throw new Error('operation_unknown', { cause })
      }
      return receipt
    }
    const row = store.findGlobalOperation(operationId, Date.now())
    if (row && (row.callerKey !== callerKey || row.fingerprint !== fingerprint)) {
      throw unavailable('workspace_create_operation_conflict')
    }
    if (row?.outcome.status !== 'succeeded' || !row.outcome.workspaceCreate) {
      throw unavailable('workspace_create_receipt_unavailable')
    }
    return row.outcome.workspaceCreate
  }
  if (!execute) {
    return read(await fromLedger())
  }
  if (!active) {
    active = new Map()
    activeByRuntime.set(runtime, active)
  }
  // Once claimed, any interruption leaves the durable outcome unknown; it cannot reopen execution.
  const running = fromLedger()
  active.set(operationId, { fingerprint, result: running })
  try {
    return read(await running)
  } finally {
    active.delete(operationId)
  }
}
